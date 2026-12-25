import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { errorMessage, LauncherError } from '../errors';
import type { JavaService } from '../launch/javaSelect';
import { silentLogger, type Logger } from '../logger';
import type { PlatformInfo } from '../platform';
import { probePortAvailable } from './ports';
import { EULA_URL, type ServerDetails, type ServerManager } from './serverManager';

export type ServerProcessState = 'starting' | 'running' | 'stopping' | 'stopped' | 'failed';

export interface ServerProcessInfo {
  serverId: string;
  state: ServerProcessState;
  pid?: number;
  port?: number;
  startedAt?: string;
  exitedAt?: string;
  exitCode?: number | null;
  signal?: string | null;
  logFile?: string;
  /** 失败时的可读错误说明（或错误码对应的信息） */
  error?: string;
  /** 最近的控制台输出（最多保留 300 行），便于 UI/CLI 回看 */
  recentLogs: string[];
}

export interface StartServerOptions {
  memoryMb?: number;
  onLog?: (line: string) => void;
  onState?: (info: ServerProcessInfo) => void;
  /** 等待服务器就绪（输出 Done）或退出/失败后再返回 */
  waitForReady?: boolean;
  readyTimeoutMs?: number;
}

export interface StopServerOptions {
  /** 直接强制结束进程，不发送 stop 命令 */
  force?: boolean;
  /** 发送 stop 后等待正常退出的时间（毫秒），超时后强制结束 */
  timeoutMs?: number;
}

export interface ServerRunnerOptions {
  servers: Pick<ServerManager, 'get'>;
  javaService: () => JavaService;
  platform: PlatformInfo;
  isPortAvailable?: (port: number) => Promise<boolean>;
  spawnProcess?: (command: string, args: string[], options: { cwd: string; windowsHide: boolean }) => ChildProcess;
  logger?: Logger;
}

interface RunningServer {
  serverId: string;
  info: ServerProcessInfo;
  child: ChildProcess;
  sink?: StartServerOptions;
  logStream: fs.WriteStream | null;
  stopRequested: boolean;
  bindError: boolean;
  ready: boolean;
  finalized: boolean;
  exitPromise: Promise<ServerProcessInfo>;
  resolveExit: (info: ServerProcessInfo) => void;
  readyWaiters: ((info: ServerProcessInfo) => void)[];
}

const MAX_RECENT_LOGS = 300;
const ANSI_PATTERN = /\u001b\[[0-9;]*m/g;

function cloneInfo(info: ServerProcessInfo): ServerProcessInfo {
  return { ...info, recentLogs: [...info.recentLogs] };
}

/**
 * 服务端进程管理：在启动器内直接启动（后台子进程）、实时收集控制台输出、通过控制台 stop 命令优雅关闭，
 * 超时后可强制结束。子进程随启动器退出而清理（不会遗留孤儿进程）。
 */
export class ServerRunner {
  private readonly servers: Pick<ServerManager, 'get'>;
  private readonly javaService: () => JavaService;
  private readonly platform: PlatformInfo;
  private readonly isPortAvailable: (port: number) => Promise<boolean>;
  private readonly spawnProcess: (command: string, args: string[], options: { cwd: string; windowsHide: boolean }) => ChildProcess;
  private readonly logger: Logger;
  private readonly running = new Map<string, RunningServer>();
  private readonly statuses = new Map<string, ServerProcessInfo>();

  constructor(options: ServerRunnerOptions) {
    this.servers = options.servers;
    this.javaService = options.javaService;
    this.platform = options.platform;
    this.isPortAvailable = options.isPortAvailable ?? probePortAvailable;
    this.spawnProcess = options.spawnProcess ?? ((command, args, opts) => spawn(command, args, { cwd: opts.cwd, windowsHide: opts.windowsHide, stdio: ['pipe', 'pipe', 'pipe'] }));
    this.logger = options.logger ?? silentLogger;
  }

  isRunning(id: string): boolean {
    const rs = this.running.get(id);
    return Boolean(rs && rs.info.state !== 'stopped' && rs.info.state !== 'failed');
  }

  hasRunning(): boolean {
    return this.running.size > 0;
  }

  status(id: string): ServerProcessInfo {
    const info = this.statuses.get(id);
    if (info) return cloneInfo(info);
    return { serverId: id, state: 'stopped', recentLogs: [] };
  }

  listStatuses(): ServerProcessInfo[] {
    return [...this.statuses.values()].map(cloneInfo);
  }

  listRunning(): ServerProcessInfo[] {
    return [...this.running.values()].map((rs) => cloneInfo(rs.info));
  }

  private publish(rs: RunningServer): void {
    this.statuses.set(rs.serverId, rs.info);
    const snapshot = cloneInfo(rs.info);
    try {
      rs.sink?.onState?.(snapshot);
    } catch (error) {
      this.logger.warn(`服务端状态回调失败：${errorMessage(error)}`);
    }
    if (rs.info.state !== 'starting') {
      const waiters = rs.readyWaiters.splice(0);
      for (const waiter of waiters) waiter(snapshot);
    }
  }

  private appendLog(rs: RunningServer, rawLine: string): void {
    const line = rawLine.replace(ANSI_PATTERN, '').replace(/\r$/, '');
    if (!line) return;
    rs.info.recentLogs.push(line);
    if (rs.info.recentLogs.length > MAX_RECENT_LOGS) rs.info.recentLogs.splice(0, rs.info.recentLogs.length - MAX_RECENT_LOGS);
    if (rs.logStream) {
      rs.logStream.write(`${line}\n`);
    }
    try {
      rs.sink?.onLog?.(line);
    } catch {
      /* 忽略回调异常 */
    }
    if (/FAILED TO BIND TO PORT|Address already in use|Perhaps a server is already running on that port/i.test(line)) {
      rs.bindError = true;
      rs.info.error = `服务端端口 ${rs.info.port ?? ''} 已被占用（FAILED TO BIND TO PORT）`;
    }
    if (!rs.ready && /Done \([^)]*\)!/.test(line)) {
      rs.ready = true;
      rs.info.state = 'running';
      this.publish(rs);
    }
  }

  private async resolveLaunch(details: ServerDetails): Promise<{ jarFile?: string; argsFile?: string; hasUserJvmArgs: boolean }> {
    if (details.launch.kind === 'jar') {
      const jarFile = details.launch.jarFile ?? '';
      if (!jarFile) {
        throw new LauncherError(`服务端「${details.name}」缺少启动 jar 信息`, {
          code: 'SERVER_FILES_MISSING',
          suggestion: '请重新创建服务端实例，或检查 server.json 是否完整。',
        });
      }
      try {
        await fsp.access(path.join(details.dir, jarFile));
      } catch {
        throw new LauncherError(`服务端启动文件缺失：${jarFile}`, {
          code: 'SERVER_FILES_MISSING',
          suggestion: `请确认服务端目录完整（${details.dir}），必要时重新创建服务端实例。`,
        });
      }
      return { jarFile, hasUserJvmArgs: false };
    }
    const argsFile = this.platform.os === 'windows' ? details.launch.winArgsFile : details.launch.unixArgsFile;
    if (!argsFile) {
      throw new LauncherError(`服务端「${details.name}」缺少 Forge/NeoForge 启动参数文件`, {
        code: 'SERVER_FILES_MISSING',
        suggestion: '请重新创建服务端实例（重新运行加载器安装器）。',
      });
    }
    try {
      await fsp.access(path.join(details.dir, ...argsFile.split('/')));
    } catch {
      throw new LauncherError(`服务端启动参数文件缺失：${argsFile}`, {
        code: 'SERVER_FILES_MISSING',
        suggestion: '请重新创建服务端实例（重新运行加载器安装器）。',
      });
    }
    let hasUserJvmArgs = false;
    try {
      await fsp.access(path.join(details.dir, 'user_jvm_args.txt'));
      hasUserJvmArgs = true;
    } catch {
      hasUserJvmArgs = false;
    }
    return { argsFile, hasUserJvmArgs };
  }

  async start(id: string, options: StartServerOptions = {}): Promise<ServerProcessInfo> {
    const existing = this.running.get(id);
    if (existing && existing.info.state !== 'stopped' && existing.info.state !== 'failed') {
      throw new LauncherError('该服务端已经在运行中', {
        code: 'SERVER_ALREADY_RUNNING',
        suggestion: '如需重启，请先停止当前服务端进程。',
      });
    }
    const details = await this.servers.get(id);
    if (details.eulaState !== 'accepted') {
      throw new LauncherError('尚未同意 Minecraft EULA，无法启动服务端', {
        code: 'EULA_CONFIRMATION_REQUIRED',
        suggestion: `请先阅读 ${EULA_URL} 并在界面/CLI 中显式确认同意 EULA（写入 eula=true）后再启动。`,
      });
    }
    const portFree = await this.isPortAvailable(details.port);
    if (!portFree) {
      throw new LauncherError(`服务端端口 ${details.port} 已被占用，无法启动「${details.name}」`, {
        code: 'SERVER_PORT_IN_USE',
        suggestion: `请关闭占用端口 ${details.port} 的程序，或修改 ${details.propertiesPath} 中的 server-port 后重试（新建服务端时会自动分配空闲端口）。`,
      });
    }
    const launch = await this.resolveLaunch(details);
    const configMaxMb = details.java?.maxMemoryMb ?? ((details.javaMajor ?? 21) >= 25 ? 4096 : 2048);
    const configMinMb = details.java?.minMemoryMb ?? 512;
    const overrideMax = options.memoryMb && options.memoryMb >= 256 ? Math.round(options.memoryMb) : undefined;
    const maxMemoryMb = overrideMax ?? configMaxMb;
    const minMemoryMb = Math.min(configMinMb, maxMemoryMb);
    const javaResult = await this.javaService().ensureJava({
      required: { majorVersion: details.javaMajor ?? 21 },
      autoDownload: true,
    });
    const javaPath = javaResult.java.path;

    const memoryArgs = [`-Xms${minMemoryMb}M`, `-Xmx${maxMemoryMb}M`];
    const args = launch.jarFile
      ? [...memoryArgs, '-jar', launch.jarFile, 'nogui']
      : [...memoryArgs, ...(launch.hasUserJvmArgs ? ['@user_jvm_args.txt'] : []), `@${launch.argsFile}`, 'nogui'];

    await fsp.mkdir(path.join(details.dir, 'logs'), { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const logFile = path.join(details.dir, 'logs', `lumen-server-${stamp}.log`);
    let logStream: fs.WriteStream | null = null;
    try {
      logStream = fs.createWriteStream(logFile, { flags: 'a' });
    } catch {
      logStream = null;
    }

    const info: ServerProcessInfo = {
      serverId: id,
      state: 'starting',
      port: details.port,
      startedAt: new Date().toISOString(),
      logFile,
      recentLogs: [],
    };
    this.statuses.set(id, info);

    let resolveExit!: (value: ServerProcessInfo) => void;
    const exitPromise = new Promise<ServerProcessInfo>((resolve) => {
      resolveExit = resolve;
    });
    let child: ChildProcess;
    try {
      child = this.spawnProcess(javaPath, args, { cwd: details.dir, windowsHide: true });
    } catch (error) {
      info.state = 'failed';
      info.error = `无法启动服务端进程：${errorMessage(error)}`;
      info.exitedAt = new Date().toISOString();
      this.statuses.set(id, info);
      logStream?.end();
      throw new LauncherError(info.error, {
        code: 'SERVER_START_FAILED',
        suggestion: '请检查 Java 路径与服务端文件是否完整后重试。',
        cause: error,
      });
    }
    const rs: RunningServer = {
      serverId: id,
      info,
      child,
      sink: options,
      logStream,
      stopRequested: false,
      bindError: false,
      ready: false,
      finalized: false,
      exitPromise,
      resolveExit,
      readyWaiters: [],
    };
    this.running.set(id, rs);
    info.pid = child.pid ?? undefined;
    if (javaResult.warning) {
      this.appendLog(rs, `[Lumen] 警告：${javaResult.warning}`);
    }
    for (const mod of details.lockedMods) {
      if (mod.local?.allowIncompatible) {
        const reasonText = mod.local.reasons && mod.local.reasons.length > 0 ? `（${mod.local.reasons.join('；')}）` : '';
        this.appendLog(rs, `[Lumen] 警告：模组 ${mod.title}（${mod.filename}）是强制导入的不兼容文件${reasonText}，服务端可能因此报错。`);
      } else if (mod.forceReasons && mod.forceReasons.length > 0) {
        this.appendLog(rs, `[Lumen] 警告：模组 ${mod.title}（${mod.filename}）是手动强制覆盖的不匹配版本（${mod.forceReasons.join('；')}），服务端可能因此报错。`);
      }
    }
    this.appendLog(rs, `[Lumen] 启动服务端「${details.name}」端口 ${details.port} · 内存 ${minMemoryMb}–${maxMemoryMb} MB · Java ${javaResult.java.version}（${javaPath}）`);
    this.publish(rs);

    const attachReader = (stream: NodeJS.ReadableStream | null | undefined) => {
      if (!stream) return;
      const rl = readline.createInterface({ input: stream });
      rl.on('line', (line) => this.appendLog(rs, line));
    };
    attachReader(child.stdout);
    attachReader(child.stderr);

    const finalize = (code: number | null, signal: NodeJS.Signals | null) => {
      if (rs.finalized) return;
      rs.finalized = true;
      if (!rs.stopRequested && !rs.ready && !rs.bindError) {
        // 启动阶段即退出，给出明确失败状态
        rs.info.state = 'failed';
        rs.info.error = `服务端进程在就绪前退出（退出码 ${code ?? '未知'}${signal ? `，信号 ${signal}` : ''}）`;
      } else {
        rs.info.state = 'failed';
        rs.info.error = `服务端进程退出（退出码 ${code ?? '未知'}${signal ? `，信号 ${signal}` : ''}）`;
      }
      if (rs.bindError) {
        rs.info.state = 'failed';
        rs.info.error = `服务端端口 ${details.port} 已被占用（FAILED TO BIND TO PORT）`;
      } else if (rs.stopRequested || (code === 0 && rs.ready)) {
        rs.info.state = 'stopped';
        delete rs.info.error;
      }
      rs.info.exitCode = code;
      rs.info.signal = signal;
      rs.info.exitedAt = new Date().toISOString();
      rs.logStream?.end();
      rs.logStream = null;
      this.running.delete(id);
      this.statuses.set(id, rs.info);
      this.publish(rs);
      rs.resolveExit(cloneInfo(rs.info));
    };

    child.once('error', (error) => {
      rs.info.error = `无法启动服务端进程：${errorMessage(error)}`;
      rs.info.state = 'failed';
      rs.info.exitedAt = new Date().toISOString();
      rs.finalized = true;
      rs.logStream?.end();
      rs.logStream = null;
      this.running.delete(id);
      this.statuses.set(id, rs.info);
      this.publish(rs);
      rs.resolveExit(cloneInfo(rs.info));
    });
    child.once('exit', (code, signal) => finalize(code, signal));

    if (options.waitForReady) {
      const timeoutMs = options.readyTimeoutMs ?? 60_000;
      const snapshot = await new Promise<ServerProcessInfo>((resolve) => {
        if (rs.info.state !== 'starting') {
          resolve(cloneInfo(rs.info));
          return;
        }
        let settled = false;
        const finish = (value: ServerProcessInfo) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(value);
        };
        // 超时不算失败：服务端可能仍在生成世界/加载，返回当前状态
        const timer = setTimeout(() => finish(cloneInfo(rs.info)), timeoutMs);
        rs.readyWaiters.push(finish);
      });
      return snapshot;
    }
    return cloneInfo(rs.info);
  }

  /** 发送 stop 命令优雅停止；超时后强制结束。force=true 时直接结束进程。 */
  async stop(id: string, options: StopServerOptions = {}): Promise<ServerProcessInfo> {
    const rs = this.running.get(id);
    if (!rs) {
      const current = this.status(id);
      if (current.state === 'stopped' || current.state === 'failed') return current;
      throw new LauncherError('该服务端没有正在运行的进程', {
        code: 'SERVER_NOT_RUNNING',
        suggestion: '服务端可能已经停止，请刷新状态。',
      });
    }
    rs.stopRequested = true;
    if (rs.info.state !== 'stopping') {
      rs.info.state = 'stopping';
      this.publish(rs);
    }
    const timeoutMs = Math.max(1000, options.timeoutMs ?? 20_000);
    if (options.force) {
      try {
        rs.child.kill();
      } catch {
        /* ignore */
      }
    } else {
      try {
        rs.child.stdin?.write('stop\n');
      } catch {
        /* stdin 可能已关闭 */
      }
    }
    const exited = await Promise.race([
      rs.exitPromise.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), options.force ? 5000 : timeoutMs)),
    ]);
    if (!exited) {
      try {
        rs.child.kill();
      } catch {
        /* ignore */
      }
      await Promise.race([rs.exitPromise, new Promise((resolve) => setTimeout(resolve, 4000))]);
    }
    return this.status(id);
  }

  sendCommand(id: string, command: string): boolean {
    const rs = this.running.get(id);
    if (!rs || !rs.child.stdin || rs.child.stdin.destroyed) return false;
    try {
      rs.child.stdin.write(`${command.replace(/[\r\n]+/g, ' ')}\n`);
      return true;
    } catch {
      return false;
    }
  }

  waitForExit(id: string): Promise<ServerProcessInfo> {
    const rs = this.running.get(id);
    if (rs) return rs.exitPromise;
    return Promise.resolve(this.status(id));
  }

  async stopAll(options: StopServerOptions = {}): Promise<void> {
    const ids = [...this.running.keys()];
    if (ids.length === 0) return;
    await Promise.all(
      ids.map((id) =>
        this.stop(id, { timeoutMs: options.timeoutMs ?? 5000, force: options.force }).catch((error) => {
          this.logger.warn(`停止服务端 ${id} 失败：${errorMessage(error)}`);
        }),
      ),
    );
  }

  /** 同步强制结束所有子进程（应用退出兜底，避免遗留孤儿进程） */
  killAll(): void {
    for (const rs of this.running.values()) {
      try {
        rs.child.kill();
      } catch {
        /* ignore */
      }
    }
  }
}
