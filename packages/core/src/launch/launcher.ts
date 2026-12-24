import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import type { LauncherConfig } from '../config/config';
import { errorMessage, LauncherError } from '../errors';
import type { Installer, JobHooks, JobProgress } from '../library/installer';
import type { ResourceLibrary } from '../library/resourceLibrary';
import type { FabricService } from '../loaders/fabric';
import type { ForgeService } from '../loaders/forge';
import type { NeoForgeService } from '../loaders/neoforge';
import { silentLogger, type Logger } from '../logger';
import type { ProfileStore } from '../profile/profileStore';
import type { Profile, Requirement } from '../profile/schema';
import { createRuleEnvironment } from '../mojang/rules';
import type { VersionJson } from '../mojang/versionJson';
import type { PlatformInfo } from '../platform';
import {
  buildLaunchCommand,
  createFeatures,
  describeCommandForLog,
  flattenArguments,
  fullCommandLine,
  type AuthInfo,
  type LaunchCommandInput,
} from './arguments';
import type { JavaService } from './javaSelect';
import { prepareNatives } from './natives';

export type LaunchState =
  | 'preparing'
  | 'resolving'
  | 'verifying'
  | 'repairing'
  | 'downloading'
  | 'launching'
  | 'running'
  | 'exited'
  | 'failed';

export interface LaunchStateInfo {
  message?: string;
  pid?: number;
  code?: number | null;
  signal?: string | null;
}

export interface LaunchRequest extends JobHooks {
  dryRun?: boolean;
  autoDownloadJava?: boolean;
  onLog?: (line: string) => void;
  onState?: (state: LaunchState, info?: LaunchStateInfo) => void;
}

export interface LaunchExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

export interface LaunchHandle {
  profileId: string;
  pid?: number;
  command: string[];
  logFile: string | null;
  state: LaunchState;
  dryRun: boolean;
  exit: Promise<LaunchExit>;
  stop(): void;
}

export { offlineUuid } from '../auth/offline';

function requirementMatchesLock(req: Requirement, lock: { source: string; project: string; projectId?: string; mode: string; versionId: string; channel?: string }): boolean {
  if (lock.source !== req.source) return false;
  const reqProject = req.project.toLowerCase();
  const projectOk = req.projectId
    ? lock.projectId?.toLowerCase() === req.projectId.toLowerCase() || lock.project.toLowerCase() === reqProject
    : lock.project.toLowerCase() === reqProject || lock.projectId?.toLowerCase() === reqProject;
  if (!projectOk) return false;
  if (lock.mode !== req.mode) return false;
  if (req.mode === 'pinned') return lock.versionId === req.pinnedVersionId;
  return (lock.channel ?? 'release') === (req.channel ?? 'release');
}

/**
 * 判断锁文件是否仍与用户当前的配置声明一致（版本、加载器、模组声明及手动覆盖）。
 * 若不一致，启动前会自动重新解析。
 */
export function lockMatchesProfile(profile: Profile): boolean {
  const lock = profile.locked;
  if (!lock) return false;
  if (lock.minecraft.version !== profile.minecraft) return false;
  if (lock.loader.type !== profile.loader.type) return false;
  if (profile.loader.version && lock.loader.version !== profile.loader.version) return false;

  const checkList = (reqs: Requirement[], locked: Profile['locked'] extends undefined ? never : NonNullable<Profile['locked']>['mods']): boolean => {
    for (const req of reqs) {
      if (!locked.some((item) => requirementMatchesLock(req, item))) return false;
    }
    for (const item of locked) {
      if (item.dependencyOf) continue;
      const matched = reqs.some((req) => requirementMatchesLock(req, item) || (
        req.source === item.source &&
        (req.projectId ? item.projectId?.toLowerCase() === req.projectId.toLowerCase() : item.project.toLowerCase() === req.project.toLowerCase())
      ));
      if (!matched) return false;
    }
    return true;
  };
  return checkList(profile.mods, lock.mods) && checkList(profile.resourcepacks, lock.resourcepacks);
}

export interface ResolvedLaunchAuth {
  auth: AuthInfo;
  /** 展示用账号描述（不包含任何令牌） */
  label: string;
}

export interface GameLauncherOptions {
  dataDir: string;
  library: ResourceLibrary;
  store: ProfileStore;
  installer: Installer;
  fabric: FabricService;
  forge: ForgeService;
  neoforge: NeoForgeService;
  javaService: JavaService;
  config: () => LauncherConfig;
  platform: PlatformInfo;
  launcherVersion: string;
  launcherName?: string;
  /** 解析启动使用的账号（离线账号或 Microsoft 正版账号，必要时自动刷新令牌） */
  resolveAuth: () => Promise<ResolvedLaunchAuth>;
  logger?: Logger;
}

/**
 * 游戏启动器：解析/校验/补全 → 选择 Java → 准备 natives → 构建参数并启动进程。
 */
export class GameLauncher {
  private readonly dataDir: string;
  private readonly library: ResourceLibrary;
  private readonly store: ProfileStore;
  private readonly installer: Installer;
  private readonly fabric: FabricService;
  private readonly forge: ForgeService;
  private readonly neoforge: NeoForgeService;
  private readonly javaService: JavaService;
  private readonly config: () => LauncherConfig;
  private readonly platform: PlatformInfo;
  private readonly launcherVersion: string;
  private readonly launcherName: string;
  private readonly resolveAuth: () => Promise<ResolvedLaunchAuth>;
  private readonly logger: Logger;
  private readonly running = new Map<string, ChildProcess>();

  constructor(options: GameLauncherOptions) {
    this.dataDir = options.dataDir;
    this.library = options.library;
    this.store = options.store;
    this.installer = options.installer;
    this.fabric = options.fabric;
    this.forge = options.forge;
    this.neoforge = options.neoforge;
    this.javaService = options.javaService;
    this.config = options.config;
    this.platform = options.platform;
    this.launcherVersion = options.launcherVersion;
    this.launcherName = options.launcherName ?? 'lumen-launcher';
    this.resolveAuth = options.resolveAuth;
    this.logger = options.logger ?? silentLogger;
  }

  isRunning(profileId: string): boolean {
    return this.running.has(profileId);
  }

  stop(profileId: string): boolean {
    const child = this.running.get(profileId);
    if (!child) return false;
    try {
      child.kill();
      return true;
    } catch {
      return false;
    }
  }

  async launch(profileId: string, request: LaunchRequest = {}): Promise<LaunchHandle> {
    const emitState = (state: LaunchState, info?: LaunchStateInfo) => request.onState?.(state, info);
    const log = (line: string) => request.onLog?.(line);
    emitState('preparing', { message: '准备启动…' });

    if (this.running.has(profileId)) {
      throw new LauncherError('该配置的游戏已经在运行中', {
        code: 'ALREADY_RUNNING',
        suggestion: '请先关闭正在运行的游戏窗口，或等待其退出。',
      });
    }

    // 把安装进度同时映射为启动状态
    const hooks: JobHooks & { onProgress?: (p: JobProgress) => void } = {
      jobId: request.jobId,
      signal: request.signal,
      onProgress: (progress) => {
        request.onProgress?.(progress);
        switch (progress.phase) {
          case 'resolve':
            emitState('resolving', { message: progress.label });
            break;
          case 'verify':
            emitState('verifying', { message: progress.label });
            break;
          case 'repair':
            emitState('repairing', { message: progress.label });
            break;
          case 'game':
          case 'libraries':
          case 'assets':
          case 'mods':
          case 'java':
            emitState('downloading', { message: progress.label });
            break;
          default:
            break;
        }
      },
    };

    // 1. 解析（锁文件缺失或与配置声明不一致时自动重新解析）
    let profile = await this.store.get(profileId);
    if (!lockMatchesProfile(profile)) {
      profile = await this.installer.resolveProfile(profileId, hooks);
    }

    // 2. 加载器与 MC 版本兼容性校验（轻量，使用缓存的 Fabric 列表）
    await this.verifyCompatibility(profile);

    // 3. 校验实例并补全缺失/损坏文件
    const ensured = await this.installer.ensureInstance(profileId, hooks);
    profile = ensured.profile;
    await this.verifyCompatibility(profile);
    const lock = profile.locked!;

    // 4. 读取生效版本 JSON（位于资源库中）
    const versionJson = await this.loadEffectiveVersionJson(profileId, profile);

    // 5. 选择 Java
    emitState('preparing', { message: '选择 Java 运行时…' });
    const javaResult = await this.javaService.ensureJava({
      required: { component: lock.minecraft.java.component, majorVersion: lock.minecraft.java.majorVersion },
      profileJavaPath: profile.java.path,
      hooks,
      autoDownload: request.autoDownloadJava,
    });
    const java = javaResult.java;
    if (javaResult.warning) {
      log(`[Lumen] 警告：${javaResult.warning}`);
      this.logger.warn(javaResult.warning);
    }
    log(`[Lumen] 使用 Java ${java.version}（${java.path}）`);

    // 6. 构建参数
    const layout = this.installer.layout(profile);
    const config = this.config();
    const features = createFeatures(profile);
    const env = createRuleEnvironment(this.platform, features);
    const clientJar = path.join(layout.versionsDir, lock.minecraft.version, `${lock.minecraft.version}.jar`);
    const classpath = [...lock.libraries.map((lib) => path.join(layout.librariesDir, ...lib.path.split('/'))), clientJar];
    const logConfigPath = lock.logging ? path.join(layout.root, 'log4j2.xml') : undefined;
    const minMemoryMb = profile.java.minMemoryMb ?? config.java.defaultMinMemoryMb;
    const maxMemoryMb = Math.max(profile.java.maxMemoryMb ?? config.java.defaultMaxMemoryMb, minMemoryMb);
    // 账号：离线账号或 Microsoft 正版账号（由 AuthService 解析，必要时刷新访问令牌）
    for (const item of [...lock.mods, ...lock.resourcepacks]) {
      if (item.source === 'local' && item.local?.allowIncompatible) {
        const reasonText = item.local.reasons && item.local.reasons.length > 0 ? `（${item.local.reasons.join('；')}）` : '';
        log(`[Lumen] 警告：${item.title}（${item.filename}）是强制导入的不兼容文件${reasonText}，如果游戏/加载器因此报错，请移除或更换该文件。`);
      } else if (item.forceReasons && item.forceReasons.length > 0) {
        log(`[Lumen] 警告：${item.title}（${item.filename}）是手动强制覆盖的不匹配版本（${item.forceReasons.join('；')}），如果游戏/加载器因此报错，请移除或更换该文件。`);
      }
    }
    emitState('preparing', { message: '准备账号凭据…' });
    const resolvedAuth = await this.resolveAuth();
    const auth: AuthInfo = resolvedAuth.auth;
    log(`[Lumen] 使用${resolvedAuth.label}（UUID ${auth.uuid}）`);
    const commandInput: LaunchCommandInput = {
      profile,
      lock,
      versionJson,
      env,
      platform: this.platform,
      instanceRoot: layout.root,
      librariesDir: layout.librariesDir,
      assetsDir: layout.assetsDir,
      nativesDir: layout.nativesDir,
      classpath,
      mainClass: lock.loader.mainClass || versionJson.mainClass,
      auth,
      minMemoryMb,
      maxMemoryMb,
      extraJvmArgs: profile.java.extraArgs ?? [],
      launcherName: this.launcherName,
      launcherVersion: this.launcherVersion,
      logConfigPath,
      logConfigArgument: versionJson.logging?.client?.argument,
    };
    const built = buildLaunchCommand(commandInput);
    if (built.unknownPlaceholders.length > 0) {
      log(`[Lumen] 警告：以下占位符未被替换：${built.unknownPlaceholders.join('、')}`);
    }

    // 7. 准备 natives 目录（传入尚未替换占位符的 JVM 参数，用于识别 ${natives_directory}/java 等子目录）
    const rawJvmTemplate = flattenArguments(versionJson.arguments?.jvm, env);
    const natives = await prepareNatives({
      nativesDir: layout.nativesDir,
      nativeLibs: lock.natives.map((lib) => ({
        absPath: path.join(layout.librariesDir, ...lib.path.split('/')),
        extractExclude: lib.extractExclude,
        label: lib.name,
      })),
      jvmArgsTemplate: rawJvmTemplate.length > 0 ? rawJvmTemplate : ['-Djava.library.path=${natives_directory}'],
      logger: this.logger,
    });
    if (natives.extractedFiles > 0) {
      log(`[Lumen] 已解压 ${natives.extractedFiles} 个 natives 文件到 ${natives.javaNativeDir}`);
    }

    const command = fullCommandLine(java.path, built);

    if (request.dryRun) {
      emitState('exited', { message: 'dry-run：仅构建命令，不启动进程' });
      return {
        profileId,
        command,
        logFile: null,
        state: 'exited',
        dryRun: true,
        exit: Promise.resolve({ code: 0, signal: null }),
        stop: () => undefined,
      };
    }

    // 8. 启动游戏进程
    await fsp.mkdir(layout.logsDir, { recursive: true });
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const logFile = path.join(layout.logsDir, `lumen-launch-${timestamp}.log`);
    const logStream = fs.createWriteStream(logFile, { flags: 'a' });
    const writeLog = (line: string) => {
      logStream.write(`${line}\n`);
      log(line);
    };
    writeLog(`[Lumen] 启动时间：${new Date().toISOString()}`);
    writeLog(`[Lumen] 配置：${profile.name}（${profile.id}），MC ${lock.minecraft.version}，加载器 ${lock.loader.type}${lock.loader.version ? ` ${lock.loader.version}` : ''}`);
    writeLog(`[Lumen] Java：${java.version}（${java.path}）`);
    writeLog(`[Lumen] 游戏目录：${layout.root}`);
    writeLog(`[Lumen] 命令：${describeCommandForLog(command)}`);

    emitState('launching', { message: '启动游戏进程…' });
    let child: ChildProcess;
    try {
      child = spawn(java.path, [...built.jvmArgs, built.mainClass, ...built.gameArgs], {
        cwd: layout.root,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: false,
      });
    } catch (error) {
      logStream.end();
      const message = `无法启动 Java 进程：${errorMessage(error)}`;
      writeLog(`[Lumen] ${message}`);
      emitState('failed', { message });
      throw new LauncherError(message, {
        code: 'SPAWN_FAILED',
        suggestion: '请确认 Java 路径可用，并检查是否有安全软件拦截。',
        cause: error,
      });
    }
    this.running.set(profileId, child);

    const pipe = (stream: NodeJS.ReadableStream | null) => {
      if (!stream) return;
      const rl = readline.createInterface({ input: stream as NodeJS.ReadableStream });
      rl.on('line', (line) => writeLog(line));
    };
    pipe(child.stdout);
    pipe(child.stderr);

    const exit = new Promise<LaunchExit>((resolve) => {
      let settled = false;
      const finish = (code: number | null, signal: NodeJS.Signals | null) => {
        if (settled) return;
        settled = true;
        this.running.delete(profileId);
        writeLog(`[Lumen] 游戏进程退出：code=${code ?? 'null'}${signal ? `, signal=${signal}` : ''}`);
        logStream.end();
        emitState('exited', { code, signal });
        resolve({ code, signal });
      };
      child.once('error', (error) => {
        writeLog(`[Lumen] 启动进程出错：${errorMessage(error)}`);
        emitState('failed', { message: errorMessage(error) });
        finish(null, null);
      });
      child.once('close', (code, signal) => finish(code, signal));
    });

    child.once('spawn', () => {
      emitState('running', { pid: child.pid, message: `游戏已启动（PID ${child.pid}）` });
      writeLog(`[Lumen] 游戏进程已启动，PID=${child.pid}`);
    });

    const handle: LaunchHandle = {
      profileId,
      pid: child.pid,
      command,
      logFile,
      state: 'running',
      dryRun: false,
      exit,
      stop: () => {
        this.stop(profileId);
      },
    };
    return handle;
  }

  private async verifyCompatibility(profile: Profile): Promise<void> {
    const lock = profile.locked;
    if (!lock) {
      throw new LauncherError(`配置「${profile.name}」尚未解析`, {
        code: 'PROFILE_NOT_RESOLVED',
        suggestion: '请重新解析配置后再启动。',
      });
    }
    if (lock.minecraft.version !== profile.minecraft) {
      throw new LauncherError(`锁文件记录的 MC 版本（${lock.minecraft.version}）与配置（${profile.minecraft}）不一致`, {
        code: 'LOCK_STALE',
        suggestion: '请重新解析配置。',
      });
    }
    if (lock.loader.type !== profile.loader.type) {
      throw new LauncherError(`锁文件记录的加载器（${lock.loader.type}）与配置（${profile.loader.type}）不一致`, {
        code: 'LOCK_STALE',
        suggestion: '请重新解析配置。',
      });
    }
    if (profile.loader.type === 'fabric') {
      if (!lock.loader.version) {
        throw new LauncherError('Fabric 配置缺少加载器版本', {
          code: 'LOADER_INCOMPATIBLE',
          suggestion: '请重新解析配置并选择 Fabric 加载器版本。',
        });
      }
      await this.fabric.assertCompatible(lock.minecraft.version, lock.loader.version);
    } else if (profile.loader.type === 'forge') {
      if (!lock.loader.version) {
        throw new LauncherError('Forge 配置缺少加载器版本', {
          code: 'LOADER_INCOMPATIBLE',
          suggestion: '请重新解析配置并选择 Forge 加载器版本。',
        });
      }
      await this.forge.assertCompatible(lock.minecraft.version, lock.loader.version);
    } else if (profile.loader.type === 'neoforge') {
      if (!lock.loader.version) {
        throw new LauncherError('NeoForge 配置缺少加载器版本', {
          code: 'LOADER_INCOMPATIBLE',
          suggestion: '请重新解析配置并选择 NeoForge 加载器版本。',
        });
      }
      await this.neoforge.assertCompatible(lock.minecraft.version, lock.loader.version);
    }
  }

  private async loadEffectiveVersionJson(profileId: string, profile: Profile): Promise<VersionJson> {
    const lock = profile.locked!;
    const hash = lock.loader.effectiveVersionJsonSha1;
    try {
      const buffer = await this.library.readObjectBuffer(hash);
      const parsed = JSON.parse(buffer.toString('utf8')) as VersionJson;
      if (parsed && typeof parsed.mainClass === 'string' && parsed.mainClass === lock.loader.mainClass) {
        return parsed;
      }
    } catch {
      /* 资源库中缺失，重新解析 */
    }
    this.logger.warn(`生效版本 JSON 缺失或损坏，重新解析配置：${profileId}`);
    const refreshed = await this.installer.resolveProfile(profileId);
    const newHash = refreshed.locked!.loader.effectiveVersionJsonSha1;
    const buffer = await this.library.readObjectBuffer(newHash);
    return JSON.parse(buffer.toString('utf8')) as VersionJson;
  }
}
