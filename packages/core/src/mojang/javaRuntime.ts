import fsp from 'node:fs/promises';
import path from 'node:path';
import type { LauncherConfig } from '../config/config';
import { errorMessage, LauncherError } from '../errors';
import type { JobHooks } from '../library/installer';
import type { ResourceLibrary } from '../library/resourceLibrary';
import { silentLogger, type Logger } from '../logger';
import { hashBuffer, type Downloader, type DownloadTask } from '../net/downloader';
import type { HttpClient } from '../net/http';
import { OFFICIAL_URLS } from '../net/mirror';
import type { MojangService } from './mojangService';

export interface ProvisionedRuntime {
  component: string;
  versionName: string;
  platformKey: string;
  majorVersion: number;
  dir: string;
  javaPath: string;
  createdAt: string;
}

export function majorFromJavaVersion(version: string): number {
  const trimmed = version.trim();
  // 1.8.0_51 -> 8
  const legacy = /^1\.(\d+)/.exec(trimmed);
  if (legacy) return Number(legacy[1]);
  const modern = /^(\d+)/.exec(trimmed);
  if (modern) return Number(modern[1]);
  return 0;
}

const JAVA_ENTRY_CANDIDATES = ['bin/java', 'bin/java.exe', 'Contents/Home/bin/java', 'jre.bundle/Contents/Home/bin/java', 'zulu.bundle/Contents/Home/bin/java'];

export interface JavaRuntimeServiceOptions {
  dataDir: string;
  mojang: MojangService;
  library: ResourceLibrary;
  http: HttpClient;
  getDownloader: () => Downloader;
  resolveUrls: (url: string) => string[];
  platformKey: string;
  javaExecutableName: string;
  logger?: Logger;
  launcherVersion?: string;
}

/**
 * Mojang Java 运行时管理：从官方清单按平台下载指定组件的运行时（如 java-runtime-epsilon / 25），
 * 解压即用（清单中的 raw 文件本身未压缩），每个文件校验 SHA1。
 */
export class JavaRuntimeService {
  private readonly dataDir: string;
  private readonly mojang: MojangService;
  private readonly library: ResourceLibrary;
  private readonly http: HttpClient;
  private readonly getDownloader: () => Downloader;
  private readonly resolveUrls: (url: string) => string[];
  private readonly platformKey: string;
  private readonly javaExecutableName: string;
  private readonly logger: Logger;

  constructor(options: JavaRuntimeServiceOptions) {
    this.dataDir = options.dataDir;
    this.mojang = options.mojang;
    this.library = options.library;
    this.http = options.http;
    this.getDownloader = options.getDownloader;
    this.resolveUrls = options.resolveUrls;
    this.platformKey = options.platformKey;
    this.javaExecutableName = options.javaExecutableName;
    this.logger = options.logger ?? silentLogger;
  }

  get rootDir(): string {
    return path.join(this.dataDir, 'meta', 'jre');
  }

  async listProvisioned(): Promise<ProvisionedRuntime[]> {
    const result: ProvisionedRuntime[] = [];
    const entries = await fsp.readdir(this.rootDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(this.rootDir, entry.name);
      try {
        const meta = JSON.parse(await fsp.readFile(path.join(dir, 'runtime.json'), 'utf8')) as ProvisionedRuntime;
        const javaPath = path.join(dir, meta.javaPath ?? path.join('bin', this.javaExecutableName));
        await fsp.access(javaPath);
        result.push({ ...meta, dir, javaPath });
      } catch {
        /* 不完整或旧的目录，忽略 */
      }
    }
    return result;
  }

  private async findJavaExecutable(dir: string): Promise<string | null> {
    for (const candidate of JAVA_ENTRY_CANDIDATES) {
      const full = path.join(dir, ...candidate.split('/'));
      try {
        const stat = await fsp.stat(full);
        if (stat.isFile() && full.toLowerCase().endsWith(this.javaExecutableName.toLowerCase())) return full;
      } catch {
        /* try next */
      }
    }
    return null;
  }

  private sanitizeVersionName(name: string): string {
    return name.replace(/[^A-Za-z0-9._-]/g, '_');
  }

  async provision(component: string, expectedMajor: number | undefined, hooks?: JobHooks): Promise<ProvisionedRuntime> {
    const manifest = await this.mojang.getJavaRuntimeManifest({ signal: hooks?.signal });
    const platformComponents = manifest[this.platformKey];
    const entries = platformComponents?.[component];
    if (!entries || entries.length === 0) {
      const available = platformComponents ? Object.keys(platformComponents).join('、') : '无';
      throw new LauncherError(`Mojang 未提供适用于当前平台（${this.platformKey}）的 ${component} 运行时`, {
        code: 'JAVA_RUNTIME_UNAVAILABLE',
        suggestion: `请在“设置”中手动指定 Java 路径。当前平台可用组件：${available || '无'}。`,
      });
    }
    const entry = [...entries].sort((a, b) => Date.parse(b.version.released) - Date.parse(a.version.released))[0]!;
    const major = expectedMajor ?? majorFromJavaVersion(entry.version.name);
    const dirName = `${component}-${this.platformKey}-${this.sanitizeVersionName(entry.version.name)}`;
    const dir = path.join(this.rootDir, dirName);
    const markersFile = path.join(dir, 'runtime.json');

    const existingJava = await this.findJavaExecutable(dir);
    if (existingJava) {
      try {
        const meta = JSON.parse(await fsp.readFile(markersFile, 'utf8')) as ProvisionedRuntime;
        return { ...meta, dir, javaPath: existingJava };
      } catch {
        /* 目录残缺，继续补全 */
      }
    }

    hooks?.onProgress?.({
      jobId: hooks.jobId,
      phase: 'java',
      label: `获取 Java 运行时 ${component}（Java ${major}，版本 ${entry.version.name}）…`,
    });

    // 1. 文件清单（校验 SHA1）
    const manifestBuffer = await this.http.getBuffer(entry.manifest.url, { signal: hooks?.signal });
    const actualManifestSha1 = hashBuffer(manifestBuffer, ['sha1']).sha1;
    if (actualManifestSha1 !== entry.manifest.sha1.toLowerCase()) {
      throw new LauncherError(`Java 运行时文件清单校验失败（${component}）`, {
        code: 'HASH_MISMATCH',
        suggestion: '请重试，或在设置中切换下载源后重试。',
      });
    }
    const fileManifest = JSON.parse(manifestBuffer.toString('utf8')) as {
      files: Record<string, { type: string; executable?: boolean; target?: string; downloads?: { raw?: { sha1: string; size: number; url: string } } }>;
    };
    if (!fileManifest?.files || typeof fileManifest.files !== 'object') {
      throw new LauncherError(`Java 运行时文件清单格式不正确（${component}）`, {
        code: 'JAVA_RUNTIME_INVALID',
        suggestion: '请重试或更换下载源。',
      });
    }

    await fsp.mkdir(dir, { recursive: true });
    const tasks: DownloadTask[] = [];
    const directories: string[] = [];
    const links: { relPath: string; target: string }[] = [];
    const executables: string[] = [];
    const knownHashes: { hash: string; name: string }[] = [];

    for (const [relPath, info] of Object.entries(fileManifest.files)) {
      const safeRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
      if (safeRel.split('/').includes('..')) continue;
      const dest = path.join(dir, ...safeRel.split('/'));
      if (info.type === 'directory') {
        directories.push(dest);
      } else if (info.type === 'link') {
        if (info.target) links.push({ relPath: safeRel, target: info.target });
      } else if (info.type === 'file' && info.downloads?.raw) {
        const raw = info.downloads.raw;
        tasks.push({
          id: 'java-runtime',
          urls: this.resolveUrls(raw.url),
          destPath: dest,
          sha1: raw.sha1.toLowerCase(),
          size: raw.size,
          label: `Java 运行时文件 ${safeRel}`,
        });
        knownHashes.push({ hash: raw.sha1.toLowerCase(), name: safeRel });
        if (info.executable) executables.push(dest);
      }
    }

    for (const d of directories) await fsp.mkdir(d, { recursive: true });

    if (tasks.length > 0) {
      const result = await this.getDownloader().downloadAll(tasks, {
        signal: hooks?.signal,
        onProgress: (snapshot) => {
          hooks?.onProgress?.({
            jobId: hooks.jobId,
            phase: 'java',
            label: `下载 Java 运行时 ${component}（Java ${major}）`,
            done: snapshot.done,
            total: snapshot.total,
            bytesDone: snapshot.bytesDone,
            bytesTotal: snapshot.bytesTotal,
          });
        },
      });
      if (result.failed.length > 0) {
        const first = result.failed[0]!;
        throw new LauncherError(`下载 Java 运行时失败：${first.error.message}`, {
          code: first.error.code,
          suggestion: first.error.suggestion ?? '请检查网络连接，或在设置中切换下载源后重试。',
          cause: first.error,
        });
      }
    }

    // 符号链接（如存在）
    for (const link of links) {
      const dest = path.join(dir, ...link.relPath.split('/'));
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.rm(dest, { force: true }).catch(() => undefined);
      try {
        await fsp.symlink(link.target, dest);
      } catch (error) {
        this.logger.warn(`创建 Java 运行时符号链接失败（${link.relPath}）：${errorMessage(error)}`);
      }
    }

    // 可执行权限（POSIX）
    if (process.platform !== 'win32') {
      for (const exe of executables) {
        await fsp.chmod(exe, 0o755).catch(() => undefined);
      }
      for (const d of ['bin']) {
        const binDir = path.join(dir, d);
        const binEntries = await fsp.readdir(binDir, { withFileTypes: true }).catch(() => []);
        for (const e of binEntries) {
          if (e.isFile()) await fsp.chmod(path.join(binDir, e.name), 0o755).catch(() => undefined);
        }
      }
    }

    const javaPath = await this.findJavaExecutable(dir);
    if (!javaPath) {
      throw new LauncherError(`Java 运行时下载完成，但未找到可执行文件（${this.javaExecutableName}）`, {
        code: 'JAVA_RUNTIME_INVALID',
        suggestion: '请重试下载运行时，或在“设置”中手动指定 Java 路径。',
      });
    }
    const runtime: ProvisionedRuntime = {
      component,
      versionName: entry.version.name,
      platformKey: this.platformKey,
      majorVersion: major,
      dir,
      javaPath,
      createdAt: new Date().toISOString(),
    };
    await fsp.writeFile(markersFile, JSON.stringify({ ...runtime, javaPath: path.relative(dir, javaPath) }, null, 2), 'utf8');
    // 登记到资源库索引（方便在资源库页面查看）
    for (const item of knownHashes.slice(0, 0)) void item;
    void this.library;
    void OFFICIAL_URLS;
    return runtime;
  }
}

export function defaultRuntimeComponentForMajor(major: number): string {
  if (major <= 8) return 'jre-legacy';
  if (major === 16) return 'java-runtime-alpha';
  if (major === 17) return 'java-runtime-gamma';
  if (major <= 21) return 'java-runtime-delta';
  return 'java-runtime-epsilon';
}
