import { app, BrowserWindow, ipcMain, Menu, shell } from 'electron';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  LauncherContext,
  MIRRORS,
  defaultDataDir,
  detectPlatform,
  silentLogger,
  toUserFacingError,
  type ConfigPatch,
  type CreateProfileInput,
  type JobHooks,
  type ProjectKind,
  type ServerType,
} from '@lumen/core';
import type { ApiResult, LumenEvent } from '../shared/api';

app.setName('LumenLauncher');
const APP_VERSION = '0.1.0';

let mainWindow: BrowserWindow | null = null;
let ctxPromise: Promise<LauncherContext> | null = null;
const runningJobs = new Map<string, AbortController>();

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

function requireContext(): Promise<LauncherContext> {
  // 并发 IPC 请求共享同一次初始化，避免重复读写 config.json 等初始化竞态
  if (!ctxPromise) {
    ctxPromise = LauncherContext.open({
      dataDir: defaultDataDir(),
      platform: detectPlatform(),
      launcherVersion: APP_VERSION,
      logger: silentLogger,
    });
  }
  return ctxPromise;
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
      return {
        version: APP_VERSION,
        platform: process.platform,
        runtimePlatformKey: context.platform.runtimePlatformKey,
        dataDir: context.dataDir,
        defaultMirror: MIRRORS.official.id,
        mirrors: Object.values(MIRRORS).map((m) => ({ id: m.id, label: m.label, description: m.description })),
      };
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
      const dir = context.installer.layout(id).root;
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
    case 'library.stats':
      return context.libraryStats();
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
