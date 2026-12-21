import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { LauncherConfig } from '../config/config';
import { errorMessage, LauncherError } from '../errors';
import type { JobHooks } from '../library/installer';
import { silentLogger, type Logger } from '../logger';
import { defaultRuntimeComponentForMajor, majorFromJavaVersion, type JavaRuntimeService } from '../mojang/javaRuntime';
import type { PlatformInfo } from '../platform';

export interface JavaProbe {
  path: string;
  version: string;
  major: number;
  vendor?: string;
  arch?: string;
  home?: string;
}

export function parseJavaProbeOutput(output: string, executablePath: string): JavaProbe | null {
  const pick = (key: string): string | undefined => {
    const match = new RegExp(`^\\s*${key.replace(/\./g, '\\.')}\\s*=\\s*(.+)$`, 'm').exec(output);
    return match?.[1]?.trim();
  };
  const version = pick('java.version');
  if (!version) return null;
  const major = majorFromJavaVersion(version);
  if (!major) return null;
  const probe: JavaProbe = { path: executablePath, version, major };
  const vendor = pick('java.vendor');
  const arch = pick('os.arch');
  const home = pick('java.home');
  if (vendor) probe.vendor = vendor;
  if (arch) probe.arch = arch;
  if (home) probe.home = home;
  return probe;
}

export function probeJava(executablePath: string, options?: { timeoutMs?: number }): Promise<JavaProbe | null> {
  return new Promise((resolve) => {
    let output = '';
    let finished = false;
    let child;
    try {
      child = spawn(executablePath, ['-XshowSettings:properties', '-version'], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      resolve(null);
      return;
    }
    const finish = (result: JavaProbe | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try {
        child?.kill();
      } catch {
        /* ignore */
      }
      finish(null);
    }, options?.timeoutMs ?? 10_000);
    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
    });
    child.on('error', () => finish(null));
    child.on('close', () => {
      finish(parseJavaProbeOutput(output, executablePath));
    });
  });
}

function findOnPath(executableName: string): string[] {
  const pathEnv = process.env.PATH ?? process.env.Path ?? '';
  const results: string[] = [];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, executableName);
    try {
      if (fs.statSync(candidate).isFile()) results.push(candidate);
    } catch {
      /* not found */
    }
  }
  return results;
}

const WINDOWS_JAVA_ROOTS = [
  'C:\\Program Files\\Java',
  'C:\\Program Files\\Eclipse Adoptium',
  'C:\\Program Files\\Microsoft',
  'C:\\Program Files\\Zulu',
  'C:\\Program Files\\BellSoft',
  'C:\\Program Files\\Amazon Corretto',
  'C:\\Program Files (x86)\\Java',
];

async function scanCommonInstallDirs(platform: PlatformInfo): Promise<string[]> {
  const results: string[] = [];
  if (platform.os === 'windows') {
    for (const root of WINDOWS_JAVA_ROOTS) {
      const entries = await fsp.readdir(root, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const exe = path.join(root, entry.name, 'bin', platform.javaExecutableName);
        try {
          if ((await fsp.stat(exe)).isFile()) results.push(exe);
        } catch {
          /* ignore */
        }
      }
    }
  } else if (platform.os === 'osx') {
    const root = '/Library/Java/JavaVirtualMachines';
    const entries = await fsp.readdir(root, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const exe = path.join(root, entry.name, 'Contents', 'Home', 'bin', 'java');
      try {
        if ((await fsp.stat(exe)).isFile()) results.push(exe);
      } catch {
        /* ignore */
      }
    }
  } else {
    const root = '/usr/lib/jvm';
    const entries = await fsp.readdir(root, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const exe = path.join(root, entry.name, 'bin', 'java');
      try {
        if ((await fsp.stat(exe)).isFile()) results.push(exe);
      } catch {
        /* ignore */
      }
    }
  }
  return results;
}

export interface EnsureJavaOptions {
  required: { component?: string; majorVersion: number };
  profileJavaPath?: string;
  hooks?: JobHooks;
  autoDownload?: boolean;
}

export interface EnsureJavaResult {
  java: JavaProbe;
  warning?: string;
  provisioned?: boolean;
}

export interface JavaServiceOptions {
  config: () => LauncherConfig;
  runtime: JavaRuntimeService;
  platform: PlatformInfo;
  logger?: Logger;
}

/**
 * Java 选择：按「配置显式路径 → 全局设置路径 → 已下载的 Mojang 运行时 → 系统 Java（精确版本优先）→ 自动下载运行时」的顺序挑选。
 */
export class JavaService {
  private readonly config: () => LauncherConfig;
  private readonly runtime: JavaRuntimeService;
  private readonly platform: PlatformInfo;
  private readonly logger: Logger;
  private readonly probeCache = new Map<string, JavaProbe | null>();
  private readonly pathCache = new Map<string, string>();

  constructor(options: JavaServiceOptions) {
    this.config = options.config;
    this.runtime = options.runtime;
    this.platform = options.platform;
    this.logger = options.logger ?? silentLogger;
  }

  async probe(executablePath: string): Promise<JavaProbe | null> {
    const key = path.resolve(executablePath);
    if (this.probeCache.has(key)) return this.probeCache.get(key) ?? null;
    const probe = await probeJava(key);
    this.probeCache.set(key, probe);
    return probe;
  }

  /** 发现所有可用的 Java（来自设置、已下载运行时、环境变量、PATH 与常见安装目录） */
  async discover(options?: { extraPaths?: string[] }): Promise<JavaProbe[]> {
    const config = this.config();
    const candidates: string[] = [];
    if (options?.extraPaths) candidates.push(...options.extraPaths);
    if (config.java.path) candidates.push(config.java.path);
    for (const rt of await this.runtime.listProvisioned()) candidates.push(rt.javaPath);
    const javaHome = process.env.JAVA_HOME;
    if (javaHome) candidates.push(path.join(javaHome, 'bin', this.platform.javaExecutableName));
    candidates.push(...findOnPath(this.platform.javaExecutableName));
    candidates.push(...(await scanCommonInstallDirs(this.platform)));

    const seen = new Set<string>();
    const probes: JavaProbe[] = [];
    for (const candidate of candidates) {
      const key = path.resolve(candidate).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const probe = await this.probe(candidate);
      if (probe) probes.push(probe);
    }
    probes.sort((a, b) => {
      const aExplicit = a.path === config.java.path ? 0 : 1;
      const bExplicit = b.path === config.java.path ? 0 : 1;
      return aExplicit - bExplicit || b.major - a.major;
    });
    return probes;
  }

  async ensureJava(options: EnsureJavaOptions): Promise<EnsureJavaResult> {
    const required = options.required.majorVersion;
    const config = this.config();
    const label = `Java ${required}`;

    // 1. 配置内显式指定的 Java 路径
    if (options.profileJavaPath) {
      const probe = await this.probe(options.profileJavaPath);
      if (!probe) {
        throw new LauncherError(`配置指定的 Java 无法运行：${options.profileJavaPath}`, {
          code: 'JAVA_INVALID',
          suggestion: '请在配置的 Java 设置中修正路径，或留空让启动器自动选择。',
        });
      }
      if (probe.major !== required) {
        if (probe.major > required) {
          return {
            java: probe,
            warning: `配置指定的 Java 版本为 ${probe.major}，高于该游戏版本期望的 ${label}，可能无法正常运行。`,
          };
        }
        throw new LauncherError(`配置指定的 Java 版本为 ${probe.major}，但该游戏版本需要 ${label}`, {
          code: 'JAVA_VERSION_MISMATCH',
          suggestion: `请在配置中改用 ${label}，或清空配置的 Java 路径以自动选择或下载。`,
        });
      }
      return { java: probe };
    }

    // 2. 全局设置中的 Java 路径
    if (config.java.path) {
      const probe = await this.probe(config.java.path);
      if (!probe) {
        throw new LauncherError(`设置中指定的 Java 无法运行：${config.java.path}`, {
          code: 'JAVA_INVALID',
          suggestion: '请在“设置”中修正 Java 路径，或清空该设置以自动选择。',
        });
      }
      if (probe.major === required) return { java: probe };
      if (probe.major > required) {
        return {
          java: probe,
          warning: `设置中指定的 Java 版本为 ${probe.major}，高于该游戏版本期望的 ${label}，可能无法正常运行。`,
        };
      }
      throw new LauncherError(`设置中指定的 Java 版本为 ${probe.major}，但该游戏版本需要 ${label}`, {
        code: 'JAVA_VERSION_MISMATCH',
        suggestion: `请在“设置”中将 Java 路径改为 ${label}，或清空该设置以自动选择或下载。`,
      });
    }

    // 3. 已下载的 Mojang 运行时（优先匹配组件名）
    const provisioned = await this.runtime.listProvisioned();
    for (const rt of provisioned) {
      const probe = await this.probe(rt.javaPath);
      if (probe && probe.major === required) return { java: probe };
    }

    // 4. 系统 Java
    const probes = await this.discover();
    const exact = probes.find((p) => p.major === required);
    if (exact) return { java: exact };
    const higher = probes.filter((p) => p.major > required).sort((a, b) => a.major - b.major)[0];
    if (higher) {
      return {
        java: higher,
        warning: `未找到 ${label}，已改用较新的 Java ${higher.major}（${higher.path}），可能无法正常运行。`,
      };
    }

    // 5. 自动下载 Mojang 运行时
    const autoDownload = options.autoDownload ?? config.java.autoDownloadRuntime;
    const found = probes.map((p) => `Java ${p.major}`).join('、');
    if (autoDownload && this.platform.runtimePlatformKey !== 'windows-x86') {
      const component = options.required.component || defaultRuntimeComponentForMajor(required);
      try {
        const rt = await this.runtime.provision(component, required, options.hooks);
        const probe = await this.probe(rt.javaPath);
        if (probe) return { java: probe, provisioned: true };
      } catch (error) {
        if (error instanceof LauncherError && error.code === 'JAVA_RUNTIME_UNAVAILABLE') {
          throw new LauncherError(error.message, {
            code: error.code,
            suggestion: error.suggestion,
            cause: error,
          });
        }
        throw new LauncherError(`自动下载 ${label} 运行时失败：${errorMessage(error)}`, {
          code: 'JAVA_DOWNLOAD_FAILED',
          suggestion: '请检查网络连接或在设置中切换下载源后重试；也可以在“设置”中手动指定 Java 路径。',
          cause: error,
        });
      }
    }

    throw new LauncherError(`未找到可用的 ${label} 运行时${found ? `（已发现：${found}，但版本不满足要求）` : ''}`, {
      code: 'JAVA_NOT_FOUND',
      suggestion: `请在“设置”中指定 ${label} 的 Java 路径，或开启“自动下载 Mojang Java 运行时”后重试。`,
    });
  }
}
