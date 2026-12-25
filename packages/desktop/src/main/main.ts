import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  LauncherContext,
  LauncherError,
  MIRRORS,
  copyDirectory,
  defaultDataDir,
  detectPlatform,
  isSubPath,
  toUserFacingError,
  type Logger,
  type ConfigPatch,
  type CreateProfileInput,
  type DeviceCodeInfo,
  type JobHooks,
  type ProjectKind,
  type ServerType,
} from '@lumen/core';
import type { ApiResult, LumenEvent } from '../shared/api';
import { translateUiText } from '../shared/i18nText';

app.setName('LumenLauncher');
// 测试/多环境时可覆盖 Electron 的 userData 目录（用于存放“当前数据目录”指针文件）
if (process.env.LUMEN_USER_DATA_DIR?.trim()) {
  app.setPath('userData', path.resolve(process.env.LUMEN_USER_DATA_DIR.trim()));
}
const APP_VERSION = '1.0.0';

let mainWindow: BrowserWindow | null = null;
let ctxPromise: Promise<LauncherContext> | null = null;
let activeContext: LauncherContext | null = null;
let currentDataDir: string | null = null;
const runningJobs = new Map<string, AbortController>();
interface PendingLogin {
  info: DeviceCodeInfo;
  controller: AbortController;
}
const pendingLogins = new Map<string, PendingLogin>();

function sendEvent(event: LumenEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('lumen:event', event);
  }
}

function jobHooks(jobId?: string, kind: 'install' | 'launch' | 'server' = 'install'): JobHooks {
  return {
    jobId,
    onProgress: (progress) => sendEvent({ type: 'progress', jobId: progress.jobId ?? jobId, progress }),
  };
}

function locationFilePath(): string {
  return path.join(app.getPath('userData'), 'launcher-location.json');
}

/** 解析当前数据目录：环境变量 LUMEN_DATA_DIR > userData 中的指针文件 > 测试用 LUMEN_USER_DATA_DIR/data > 平台默认目录 */
async function resolveCurrentDataDir(): Promise<string> {
  if (currentDataDir) return currentDataDir;
  const fromEnv = process.env.LUMEN_DATA_DIR?.trim();
  if (fromEnv) {
    currentDataDir = path.resolve(fromEnv);
    return currentDataDir;
  }
  try {
    const raw = JSON.parse(await fsp.readFile(locationFilePath(), 'utf8')) as { dataDir?: unknown };
    if (typeof raw.dataDir === 'string' && raw.dataDir.trim()) {
      currentDataDir = path.resolve(raw.dataDir.trim());
      return currentDataDir;
    }
  } catch {
    /* 尚无指针文件 */
  }
  if (process.env.LUMEN_USER_DATA_DIR?.trim()) {
    currentDataDir = path.join(app.getPath('userData'), 'data');
    return currentDataDir;
  }
  currentDataDir = defaultDataDir();
  return currentDataDir;
}

/** 桌面端日志：追加写入 <数据目录>/logs/launcher.log（便于排查登录、下载与启动问题；不记录令牌） */
function createDesktopLogger(dataDir: string): Logger {
  const logFile = path.join(dataDir, 'logs', 'launcher.log');
  const write = (level: string, message: string, args: unknown[]) => {
    const extra = args.length > 0 ? ` ${args.map((a) => (a instanceof Error ? a.stack ?? a.message : typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}` : '';
    const line = `${new Date().toISOString()} [${level}] ${message}${extra}`;
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      fs.appendFileSync(logFile, `${line}\n`, 'utf8');
      if (fs.statSync(logFile).size > 2 * 1024 * 1024) {
        // 简单轮转：超过 2MB 时保留最近 512KB
        const content = fs.readFileSync(logFile, 'utf8');
        fs.writeFileSync(logFile, content.slice(-512 * 1024), 'utf8');
      }
    } catch {
      /* 日志失败不影响主流程 */
    }
  };
  return {
    info: (message, ...args) => write('INFO', message, args),
    warn: (message, ...args) => write('WARN', message, args),
    error: (message, ...args) => write('ERROR', message, args),
  };
}

async function openContextFor(dataDir: string): Promise<LauncherContext> {
  const context = await LauncherContext.open({
    dataDir,
    platform: detectPlatform(),
    launcherVersion: APP_VERSION,
    logger: createDesktopLogger(dataDir),
  });
  activeContext = context;
  return context;
}

function requireContext(): Promise<LauncherContext> {
  // 并发 IPC 请求共享同一次初始化，避免重复读写 config.json 等初始化竞态
  if (!ctxPromise) {
    ctxPromise = resolveCurrentDataDir().then((dataDir) => openContextFor(dataDir));
    ctxPromise.catch(() => {
      ctxPromise = null;
    });
  }
  return ctxPromise;
}

async function buildAppInfo(context: LauncherContext) {
  return {
    version: APP_VERSION,
    platform: process.platform,
    runtimePlatformKey: context.platform.runtimePlatformKey,
    dataDir: context.dataDir,
    defaultMirror: MIRRORS.official.id,
    mirrors: Object.values(MIRRORS).map((m) => ({ id: m.id, label: m.label, description: m.description })),
  };
}

interface IpcParams {
  [key: string]: unknown;
}

function asString(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`参数 ${name} 必须是非空字符串`);
  return value;
}

async function handleInvoke(method: string, params: IpcParams): Promise<unknown> {
  const context = await requireContext();
  switch (method) {
    case 'app.info':
      return buildAppInfo(context);
    case 'dialog.pickDirectory': {
      const uiLang = context.config.language === 'zh' ? 'zh' : 'en';
      const dialogOptions = {
        title: typeof params.title === 'string' ? translateUiText(params.title, uiLang) : uiLang === 'zh' ? '选择文件夹' : 'Choose folder',
        defaultPath: typeof params.defaultPath === 'string' ? params.defaultPath : undefined,
        properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[],
      };
      const result = mainWindow ? await dialog.showOpenDialog(mainWindow, dialogOptions) : await dialog.showOpenDialog(dialogOptions);
      if (result.canceled || result.filePaths.length === 0) return null;
      return result.filePaths[0]!;
    }
    case 'dialog.pickFile': {
      const uiLang = context.config.language === 'zh' ? 'zh' : 'en';
      const rawFilters = Array.isArray(params.filters) ? (params.filters as { name?: unknown; extensions?: unknown }[]) : [];
      const filters = rawFilters
        .filter((f) => Array.isArray(f?.extensions))
        .map((f) => ({
          name: typeof f.name === 'string' ? translateUiText(f.name, uiLang) : uiLang === 'zh' ? '文件' : 'Files',
          extensions: (f.extensions as unknown[]).filter((e): e is string => typeof e === 'string'),
        }));
      const dialogOptions = {
        title: typeof params.title === 'string' ? translateUiText(params.title, uiLang) : uiLang === 'zh' ? '选择文件' : 'Choose file',
        defaultPath: typeof params.defaultPath === 'string' ? params.defaultPath : undefined,
        properties: ['openFile'] as 'openFile'[],
        filters: filters.length > 0 ? filters : undefined,
      };
      const result = mainWindow ? await dialog.showOpenDialog(mainWindow, dialogOptions) : await dialog.showOpenDialog(dialogOptions);
      if (result.canceled || result.filePaths.length === 0) return null;
      return result.filePaths[0]!;
    }
    case 'app.switchDataDir': {
      const newDirRaw = asString(params.newDir, 'newDir');
      const newDir = path.resolve(newDirRaw);
      const migrate = params.migrate !== false;
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      const oldDir = context.dataDir;
      const { profiles } = await context.listProfiles();
      if (profiles.some((p) => context.gameLauncher.isRunning(p.id))) {
        throw new LauncherError('游戏正在运行中，无法切换数据目录', {
          code: 'DATA_DIR_BUSY',
          suggestion: '请先关闭正在运行的游戏，然后再切换数据目录。',
        });
      }
      if (context.listRunningServers().length > 0) {
        throw new LauncherError('有服务端正在运行中，无法切换数据目录', {
          code: 'DATA_DIR_BUSY',
          suggestion: '请先停止所有正在运行的服务端进程，然后再切换数据目录。',
        });
      }
      if (path.resolve(oldDir) === newDir) {
        return { info: await buildAppInfo(context), migrated: false, files: 0 };
      }
      if (isSubPath(oldDir, newDir) || isSubPath(newDir, oldDir)) {
        throw new LauncherError('新的数据目录不能是当前数据目录的上级或子目录', {
          code: 'DATA_DIR_INVALID',
          suggestion: '请选择其它目录（例如另一个磁盘上的文件夹）。',
        });
      }
      let files = 0;
      let migrated = false;
      if (migrate) {
        sendEvent({ type: 'progress', jobId, progress: { jobId, phase: 'datadir', label: '正在迁移数据目录…' } });
        const result = await copyDirectory(oldDir, newDir, {
          onProgress: (p) => {
            sendEvent({ type: 'progress', jobId, progress: { jobId, phase: 'datadir', label: '正在迁移数据目录…', done: p.files, bytesDone: p.bytes } });
          },
        });
        files = result.files;
        migrated = true;
      } else {
        await fsp.mkdir(newDir, { recursive: true });
      }
      await fsp.mkdir(app.getPath('userData'), { recursive: true });
      await fsp.writeFile(locationFilePath(), JSON.stringify({ dataDir: newDir }, null, 2), 'utf8');
      // 重新初始化内核上下文（新目录拥有自己的 config.json / accounts.json / profiles / library 等）
      currentDataDir = newDir;
      ctxPromise = null;
      const newContext = await requireContext();
      sendEvent({ type: 'progress', jobId, progress: { jobId, phase: 'datadir', label: `数据目录已切换（迁移 ${files} 个文件）`, done: 1, total: 1 } });
      return { info: await buildAppInfo(newContext), migrated, files };
    }
    case 'library.switchDir': {
      const newDir = typeof params.newDir === 'string' && params.newDir.trim() ? params.newDir.trim() : null;
      const migrate = params.migrate !== false;
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      const result = await context.switchLibraryDir({ newDir, migrate, hooks: jobHooks(jobId) });
      return { config: result.config, migrated: result.migrated, files: result.files, bytes: result.bytes };
    }
    case 'auth.accounts':
      return context.listAccounts();
    case 'auth.startDeviceCode': {
      const info = await context.authService.startDeviceCode();
      const flowId = `login-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      pendingLogins.set(flowId, { info, controller: new AbortController() });
      return { flowId, info };
    }
    case 'auth.completeLogin': {
      const flowId = asString(params.flowId, 'flowId');
      const pending = pendingLogins.get(flowId);
      if (!pending) {
        throw new LauncherError('登录会话不存在或已结束', {
          code: 'LOGIN_FLOW_NOT_FOUND',
          suggestion: '请重新点击“使用 Microsoft 登录”。',
        });
      }
      try {
        const account = await context.authService.completeDeviceLogin(pending.info, { signal: pending.controller.signal });
        // 登录成功后自动切换为使用正版账号启动
        await context.updateConfig({ account: { type: 'microsoft' } });
        return account;
      } finally {
        pendingLogins.delete(flowId);
      }
    }
    case 'auth.cancelLogin': {
      const flowId = asString(params.flowId, 'flowId');
      const pending = pendingLogins.get(flowId);
      if (pending) {
        pending.controller.abort();
        pendingLogins.delete(flowId);
      }
      return { ok: true };
    }
    case 'auth.refresh': {
      const id = asString(params.id, 'id');
      return context.refreshAccount(id);
    }
    case 'auth.setActive': {
      const id = typeof params.id === 'string' && params.id ? params.id : null;
      return context.setActiveAccount(id);
    }
    case 'auth.remove': {
      const id = asString(params.id, 'id');
      return context.removeAccount(id);
    }
    case 'config.get':
      return context.config;
    case 'config.update':
      return context.updateConfig((params.patch ?? {}) as ConfigPatch);
    case 'mojang.versions': {
      const result = await context.listVersions({ force: Boolean(params.force) });
      return {
        latest: result.latest,
        versions: result.versions.map((v) => ({ id: v.id, type: v.type, url: v.url, time: v.time, releaseTime: v.releaseTime, sha1: v.sha1 })),
        stale: result.stale,
        fetchedAt: result.fetchedAt,
      };
    }
    case 'fabric.loaders':
      return context.listFabricLoaders(asString(params.minecraft, 'minecraft'), { force: Boolean(params.force) });
    case 'projects.search':
      return context.searchProjects(params as never);
    case 'projects.versions':
      return context.listProjectVersions({
        source: params.source === 'curseforge' ? 'curseforge' : 'modrinth',
        project: asString(params.project, 'project'),
        kind: (params.kind === 'resourcepack' ? 'resourcepack' : 'mod') as ProjectKind,
        mcVersion: asString(params.mcVersion, 'mcVersion'),
        loader: (params.loader as 'vanilla' | 'fabric' | 'forge' | 'neoforge' | undefined) as never,
      });
    case 'profiles.list':
      return context.listProfiles();
    case 'profiles.get':
      return context.getProfile(asString(params.id, 'id'));
    case 'profiles.create': {
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.createProfile(params.input as CreateProfileInput, jobHooks(jobId));
    }
    case 'profiles.update': {
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.updateProfile(asString(params.id, 'id'), params.patch as never, jobHooks(jobId));
    }
    case 'profiles.delete': {
      const id = asString(params.id, 'id');
      context.gameLauncher.stop(id);
      await context.deleteProfile(id);
      return { ok: true };
    }
    case 'profiles.addRequirement': {
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.addRequirement(
        asString(params.profileId, 'profileId'),
        (params.kind === 'resourcepack' ? 'resourcepack' : 'mod') as ProjectKind,
        params.requirement as never,
        jobHooks(jobId),
      );
    }
    case 'profiles.removeRequirement': {
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.removeRequirement(
        asString(params.profileId, 'profileId'),
        (params.kind === 'resourcepack' ? 'resourcepack' : 'mod') as ProjectKind,
        Number(params.index),
        jobHooks(jobId),
      );
    }
    case 'profiles.setOverride': {
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.setRequirementOverride(
        asString(params.profileId, 'profileId'),
        (params.kind === 'resourcepack' ? 'resourcepack' : 'mod') as ProjectKind,
        Number(params.index),
        params.override as never,
        jobHooks(jobId),
      );
    }
    case 'profiles.resolve': {
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.resolveProfile(asString(params.id, 'id'), jobHooks(jobId));
    }
    case 'profiles.install': {
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.installProfile(asString(params.id, 'id'), { forceResolve: Boolean(params.forceResolve), ...jobHooks(jobId) });
    }
    case 'profiles.validate': {
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.validateInstance(asString(params.id, 'id'), jobHooks(jobId));
    }
    case 'profiles.launch': {
      const id = asString(params.id, 'id');
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      const handle = await context.launchProfile(id, {
        jobId,
        onProgress: (progress) => sendEvent({ type: 'progress', jobId: progress.jobId ?? jobId, progress }),
        onLog: (line) => sendEvent({ type: 'launch-log', profileId: id, line }),
        onState: (state, info) => sendEvent({ type: 'launch-state', profileId: id, state, info }),
      });
      void handle.exit.then(() => undefined);
      return { pid: handle.pid, logFile: handle.logFile, dryRun: handle.dryRun };
    }
    case 'profiles.stop': {
      const id = asString(params.id, 'id');
      return context.gameLauncher.stop(id);
    }
    case 'profiles.instanceDir': {
      const id = asString(params.id, 'id');
      const dir = await context.getInstanceDir(id);
      await fsp.mkdir(dir, { recursive: true });
      return dir;
    }
    case 'profiles.running': {
      const { profiles } = await context.listProfiles();
      return profiles.filter((p) => context.gameLauncher.isRunning(p.id)).map((p) => p.id);
    }
    case 'servers.versions':
      return context.serverVersions(params.type as ServerType);
    case 'servers.builds':
      return context.serverBuilds(params.type as ServerType, asString(params.minecraft, 'minecraft'));
    case 'servers.list':
      return context.listServers();
    case 'servers.create': {
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.createServer(params.input as never, { jobId, onProgress: (progress) => sendEvent({ type: 'progress', jobId: progress.jobId ?? jobId, progress }) });
    }
    case 'servers.acceptEula': {
      const id = asString(params.id, 'id');
      return context.acceptServerEula(id, { confirmed: params.confirmed === true });
    }
    case 'servers.updateConfig': {
      const id = asString(params.id, 'id');
      return context.updateServerConfig(id, params.patch as never);
    }
    case 'servers.delete': {
      const id = asString(params.id, 'id');
      return context.deleteServer(id, { confirmed: params.confirmed === true });
    }
    case 'servers.addMod': {
      const id = asString(params.id, 'id');
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.addServerMod(id, params.input as never, { jobId, onProgress: (progress) => sendEvent({ type: 'progress', jobId: progress.jobId ?? jobId, progress }) });
    }
    case 'servers.removeMod': {
      const id = asString(params.id, 'id');
      const index = typeof params.index === 'number' ? params.index : Number(params.index);
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.removeServerMod(id, index, { jobId, onProgress: (progress) => sendEvent({ type: 'progress', jobId: progress.jobId ?? jobId, progress }) });
    }
    case 'servers.inspectMod': {
      const id = asString(params.id, 'id');
      return context.inspectServerMod(id, asString(params.filePath, 'filePath'));
    }
    case 'servers.importMod': {
      const id = asString(params.id, 'id');
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.importServerMod(id, asString(params.filePath, 'filePath'), {
        force: params.force === true,
        jobId,
        onProgress: (progress) => sendEvent({ type: 'progress', jobId: progress.jobId ?? jobId, progress }),
      });
    }
    case 'servers.installMods': {
      const id = asString(params.id, 'id');
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.installServerMods(id, { jobId, onProgress: (progress) => sendEvent({ type: 'progress', jobId: progress.jobId ?? jobId, progress }) });
    }
    case 'servers.inspectLibraryMod': {
      const id = asString(params.id, 'id');
      return context.inspectServerLibraryMod(id, asString(params.hash, 'hash'));
    }
    case 'servers.importLibraryMod': {
      const id = asString(params.id, 'id');
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.importServerLibraryMod(id, asString(params.hash, 'hash'), {
        force: params.force === true,
        jobId,
        onProgress: (progress) => sendEvent({ type: 'progress', jobId: progress.jobId ?? jobId, progress }),
      });
    }
    case 'loaders.versions': {
      const type = params.type;
      if (type !== 'fabric' && type !== 'forge' && type !== 'neoforge') throw new Error('参数 type 必须是 fabric、forge 或 neoforge');
      return context.listLoaderVersions(type, asString(params.minecraft, 'minecraft'));
    }
    case 'profiles.inspectImport': {
      const kind = params.kind === 'resourcepack' ? 'resourcepack' : 'mod';
      return context.inspectImport(asString(params.id, 'id'), kind, asString(params.filePath, 'filePath'));
    }
    case 'profiles.importFile': {
      const kind = params.kind === 'resourcepack' ? 'resourcepack' : 'mod';
      const id = asString(params.id, 'id');
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.importLocalFile(id, kind, asString(params.filePath, 'filePath'), {
        force: params.force === true,
        jobId,
        onProgress: (progress) => sendEvent({ type: 'progress', jobId: progress.jobId ?? jobId, progress }),
      });
    }
    case 'profiles.modSides':
      return context.getProfileModSides(asString(params.id, 'id'));
    case 'profiles.inspectLibraryImport': {
      const kind = params.kind === 'resourcepack' ? 'resourcepack' : 'mod';
      return context.inspectLibraryImport(asString(params.id, 'id'), kind, asString(params.hash, 'hash'));
    }
    case 'profiles.importLibraryObject': {
      const kind = params.kind === 'resourcepack' ? 'resourcepack' : 'mod';
      const id = asString(params.id, 'id');
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.importLibraryObject(id, kind, asString(params.hash, 'hash'), {
        force: params.force === true,
        jobId,
        onProgress: (progress) => sendEvent({ type: 'progress', jobId: progress.jobId ?? jobId, progress }),
      });
    }
    case 'servers.start': {
      const id = asString(params.id, 'id');
      const memoryMb = typeof params.memoryMb === 'number' && Number.isFinite(params.memoryMb) ? params.memoryMb : undefined;
      return context.startServer(id, {
        memoryMb,
        onLog: (line) => sendEvent({ type: 'server-log', serverId: id, line }),
        onState: (info) => sendEvent({ type: 'server-state', serverId: id, info }),
      });
    }
    case 'servers.stop': {
      const id = asString(params.id, 'id');
      const force = params.force === true;
      const timeoutMs = typeof params.timeoutMs === 'number' && Number.isFinite(params.timeoutMs) ? params.timeoutMs : undefined;
      return context.stopServer(id, { force, timeoutMs });
    }
    case 'servers.status':
      return context.getServerProcessStatus(asString(params.id, 'id'));
    case 'servers.running':
      return context.listRunningServers();
    case 'servers.sendCommand': {
      const id = asString(params.id, 'id');
      return { sent: context.sendServerCommand(id, asString(params.command, 'command')) };
    }
    case 'servers.importProfile': {
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.importProfileToServer(params.input as never, {
        jobId,
        onProgress: (progress) => sendEvent({ type: 'progress', jobId: progress.jobId ?? jobId, progress }),
      });
    }
    case 'worlds.scan':
      return context.scanWorlds();
    case 'worlds.list':
      return context.listWorlds();
    case 'worlds.remove':
      return context.removeWorld(asString(params.id, 'id'));
    case 'worlds.importProfile': {
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.importWorldToProfile(asString(params.worldId, 'worldId'), asString(params.profileId, 'profileId'), {
        targetName: typeof params.targetName === 'string' ? params.targetName : undefined,
        overwrite: params.overwrite === true,
        jobId,
        onProgress: (progress) => sendEvent({ type: 'progress', jobId: progress.jobId ?? jobId, progress }),
      });
    }
    case 'worlds.importServer': {
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.importWorldToServer(asString(params.worldId, 'worldId'), asString(params.serverId, 'serverId'), {
        overwrite: params.overwrite === true,
        jobId,
        onProgress: (progress) => sendEvent({ type: 'progress', jobId: progress.jobId ?? jobId, progress }),
      });
    }
    case 'worlds.setSeed': {
      const seed = typeof params.seed === 'string' ? params.seed : null;
      return context.setWorldManualSeed(asString(params.id, 'id'), seed);
    }
    case 'worlds.backup': {
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.createWorldBackup(asString(params.worldId, 'worldId'), {
        allowRunning: params.allowRunning === true,
        jobId,
        onProgress: (progress) => sendEvent({ type: 'progress', jobId: progress.jobId ?? jobId, progress }),
      });
    }
    case 'worlds.backups':
      return context.listWorldBackups();
    case 'worlds.deleteBackup':
      return context.deleteWorldBackup(asString(params.id, 'id'));
    case 'worlds.restoreBackupProfile': {
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.restoreWorldBackupToProfile(asString(params.backupId, 'backupId'), asString(params.profileId, 'profileId'), {
        targetName: typeof params.targetName === 'string' ? params.targetName : undefined,
        overwrite: params.overwrite === true,
        jobId,
        onProgress: (progress) => sendEvent({ type: 'progress', jobId: progress.jobId ?? jobId, progress }),
      });
    }
    case 'worlds.restoreBackupServer': {
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      return context.restoreWorldBackupToServer(asString(params.backupId, 'backupId'), asString(params.serverId, 'serverId'), {
        overwrite: params.overwrite === true,
        jobId,
        onProgress: (progress) => sendEvent({ type: 'progress', jobId: progress.jobId ?? jobId, progress }),
      });
    }
    case 'library.stats':
      return context.libraryStats();
    case 'library.files': {
      const kind = params.kind === 'resourcepack' ? 'resourcepack' : 'mod';
      return context.listLibraryFiles(kind);
    }
    case 'library.importFile':
      return context.importFileToLibrary(asString(params.filePath, 'filePath'));
    case 'library.rebuild': {
      const jobId = typeof params.jobId === 'string' ? params.jobId : undefined;
      sendEvent({ type: 'progress', jobId, progress: { jobId, phase: 'library', label: '重建索引并重新计算引用计数…' } });
      const result = await context.rebuildIndex();
      return result.rebuild;
    }
    case 'java.discover':
      return context.detectJavas();
    case 'java.runtimes':
      return context.listProvisionedRuntimes();
    case 'shell.openPath': {
      const target = asString(params.path, 'path');
      const error = await shell.openPath(target);
      if (error) throw new Error(error);
      return { ok: true };
    }
    case 'shell.openExternal': {
      const url = asString(params.url, 'url');
      if (!/^https?:\/\//i.test(url)) throw new Error('只允许打开 http/https 链接');
      await shell.openExternal(url);
      return { ok: true };
    }
    default:
      throw new Error(`未知的 IPC 方法：${method}`);
  }
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1080,
    minHeight: 700,
    show: false,
    backgroundColor: '#101319',
    title: 'Lumen Launcher',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.webContents.on('before-input-event', (_event, input) => {
    if (input.type === 'keyDown' && (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i'))) {
      mainWindow?.webContents.toggleDevTools();
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  const devServer = process.env.LUMEN_RENDERER_DEV_URL;
  if (devServer) {
    void mainWindow.loadURL(devServer);
  } else {
    void mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  }
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  let quittingAfterServerStop = false;
  app.on('before-quit', (event) => {
    const context = activeContext;
    if (!context) return;
    if (quittingAfterServerStop) return;
    if (context.serverRunner.hasRunning()) {
      event.preventDefault();
      quittingAfterServerStop = true;
      void context
        .stopAllServers({ timeoutMs: 5000 })
        .catch(() => undefined)
        .finally(() => {
          context.killServerProcesses();
          app.quit();
        });
    } else {
      context.killServerProcesses();
    }
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    ipcMain.handle('lumen:invoke', async (_event, method: string, params: IpcParams): Promise<ApiResult<unknown>> => {
      try {
        const result = await handleInvoke(method, params ?? {});
        return { ok: true, result };
      } catch (error) {
        return { ok: false, error: toUserFacingError(error) };
      }
    });
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    for (const controller of runningJobs.values()) controller.abort();
    if (process.platform !== 'darwin') app.quit();
  });
}

export { jobHooks };
