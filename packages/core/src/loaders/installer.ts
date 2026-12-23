import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { LauncherConfig } from '../config/config';
import { errorMessage, LauncherError } from '../errors';
import type { JobHooks } from '../library/installer';
import { primaryHash, type ResourceLibrary } from '../library/resourceLibrary';
import type { JavaService } from '../launch/javaSelect';
import type { FabricService } from './fabric';
import type { ForgeService } from './forge';
import type { NeoForgeService, NeoForgeInstallerInfo } from './neoforge';
import { silentLogger, type Logger } from '../logger';
import { hashBuffer, type Downloader, type HashSpec } from '../net/downloader';
import type { HttpClient } from '../net/http';
import { BMCLAPI_BASE, toBmclapiUrl } from '../net/mirror';
import type { MojangService } from '../mojang/mojangService';
import type { VersionJson } from '../mojang/versionJson';

export type ModdedLoaderType = 'forge' | 'neoforge';

export interface InstalledClientLoader {
  type: ModdedLoaderType;
  minecraft: string;
  loaderVersion: string;
  effectiveVersionId: string;
  installDir: string;
  versionJsonPath: string;
  /** 加载器版本 JSON（NeoForge 若经镜像改写，库下载地址已还原为官方地址） */
  versionJson: VersionJson;
  /** 规范化后的加载器版本 JSON 文本（用于 profileSha1 与合并） */
  canonicalRaw: string;
}

export interface ForgeServerInstallResult {
  installDir: string;
  shimJar: string;
  winArgsFile: string;
  unixArgsFile: string;
}

export interface NeoForgeServerInstallResult {
  installDir: string;
  winArgsFile: string;
  unixArgsFile: string;
}

export interface FabricServerInstallResult {
  installDir: string;
  launcherJar: string;
  serverJar: string;
}

export interface LoaderInstallerOptions {
  dataDir: string;
  http: HttpClient;
  library: ResourceLibrary;
  mojang: MojangService;
  fabric: FabricService;
  forge: ForgeService;
  neoforge: NeoForgeService;
  javaService: () => JavaService;
  getDownloader: () => Downloader;
  /** 当前镜像偏好下的候选 URL */
  resolveUrls: (url: string) => string[];
  config: () => LauncherConfig;
  logger?: Logger;
}

interface InstallMarker {
  type: string;
  minecraft: string;
  loaderVersion: string;
  versionId: string;
  urlsRewritten?: boolean;
  installedAt: string;
}

/**
 * 加载器安装器服务：通过官方安装器（Forge / NeoForge 安装器，Fabric 安装器）执行
 * headless 安装（客户端 / 服务端），并返回生成物（版本 JSON、启动参数文件等）。
 * 安装器本身从资源库（已校验哈希）读取。
 */
export class LoaderInstallerService {
  private readonly dataDir: string;
  private readonly http: HttpClient;
  private readonly library: ResourceLibrary;
  private readonly mojang: MojangService;
  private readonly fabric: FabricService;
  private readonly forge: ForgeService;
  private readonly neoforge: NeoForgeService;
  private readonly javaService: () => JavaService;
  private readonly getDownloader: () => Downloader;
  private readonly resolveUrls: (url: string) => string[];
  private readonly config: () => LauncherConfig;
  private readonly logger: Logger;

  constructor(options: LoaderInstallerOptions) {
    this.dataDir = options.dataDir;
    this.http = options.http;
    this.library = options.library;
    this.mojang = options.mojang;
    this.fabric = options.fabric;
    this.forge = options.forge;
    this.neoforge = options.neoforge;
    this.javaService = options.javaService;
    this.getDownloader = options.getDownloader;
    this.resolveUrls = options.resolveUrls;
    this.config = options.config;
    this.logger = options.logger ?? silentLogger;
  }

  get installsRoot(): string {
    return path.join(this.dataDir, 'loader-installs');
  }

  clientInstallDir(type: ModdedLoaderType, mcVersion: string, loaderVersion: string): string {
    return path.join(this.installsRoot, `client-${type}-${mcVersion}-${loaderVersion}`);
  }

  private markerPath(dir: string): string {
    return path.join(dir, '.lumen-installed.json');
  }

  private async readMarker(dir: string): Promise<InstallMarker | null> {
    try {
      return JSON.parse(await fsp.readFile(this.markerPath(dir), 'utf8')) as InstallMarker;
    } catch {
      return null;
    }
  }

  private async writeMarker(dir: string, marker: InstallMarker): Promise<void> {
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(this.markerPath(dir), JSON.stringify(marker, null, 2), 'utf8');
  }

  private async resolveInstallerJava(vanilla: VersionJson, hooks?: JobHooks): Promise<string> {
    const javaVersion = vanilla.javaVersion ?? { majorVersion: 17, component: 'java-runtime-gamma' };
    hooks?.onProgress?.({
      jobId: hooks?.jobId,
      phase: 'loader',
      label: `准备 Java ${javaVersion.majorVersion} 以运行加载器安装器…`,
    });
    const result = await this.javaService().ensureJava({
      required: { component: javaVersion.component, majorVersion: javaVersion.majorVersion },
      hooks,
    });
    return result.java.path;
  }

  private async runInstallerJava(javaPath: string, args: string[], cwd: string, label: string, hooks?: JobHooks): Promise<void> {
    await fsp.mkdir(cwd, { recursive: true });
    await new Promise<void>((resolve, reject) => {
      let tail: string[] = [];
      let settled = false;
      const child = spawn(javaPath, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const onAbort = () => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
      };
      hooks?.signal?.addEventListener('abort', onAbort, { once: true });
      let lastEmit = 0;
      const handleLine = (line: string) => {
        const text = line.replace(/\u0000/g, '').trim();
        if (!text) return;
        tail.push(text);
        if (tail.length > 8) tail.shift();
        this.logger.info(`[installer:${label}] ${text}`);
        const now = Date.now();
        if (now - lastEmit > 150) {
          lastEmit = now;
          hooks?.onProgress?.({ jobId: hooks?.jobId, phase: 'loader', label: `${label}：${text.slice(0, 90)}` });
        }
      };
      const attach = (stream: NodeJS.ReadableStream | null) => {
        if (!stream) return;
        const rl = readline.createInterface({ input: stream });
        rl.on('line', handleLine);
      };
      attach(child.stdout);
      attach(child.stderr);
      child.once('error', (error) => {
        if (settled) return;
        settled = true;
        hooks?.signal?.removeEventListener('abort', onAbort);
        reject(
          new LauncherError(`无法启动加载器安装器：${errorMessage(error)}`, {
            code: 'LOADER_INSTALL_FAILED',
            suggestion: '请检查 Java 运行环境是否可用。',
            cause: error,
          }),
        );
      });
      child.once('close', (code) => {
        if (settled) return;
        settled = true;
        hooks?.signal?.removeEventListener('abort', onAbort);
        if (hooks?.signal?.aborted) {
          reject(new LauncherError('已取消加载器安装', { code: 'CANCELLED', suggestion: '可重试。' }));
          return;
        }
        if (code !== 0) {
          const detail = tail.slice(-3).join(' | ');
          reject(
            new LauncherError(`${label} 执行失败（退出码 ${code}）`, {
              code: 'LOADER_INSTALL_FAILED',
              suggestion: `安装器输出：${detail || '（无输出）'}。请检查网络连接与 Java 版本后重试；也可查看 logs/launcher.log。`,
              details: { tail },
            }),
          );
          return;
        }
        resolve();
      });
    });
  }

  /**
   * 保证安装器 jar 位于资源库中（有发布哈希时强制校验；没有时按 HTTPS 下载并记录实际 SHA-1）。
   */
  private async ensureInstallerJar(
    info: { fileName: string; url: string; sha1?: string },
    label: string,
    hooks?: JobHooks,
  ): Promise<{ jarPath: string; hash: string }> {
    if (info.sha1) {
      await this.library.ensureObject(
        {
          kind: 'loader_installer',
          name: info.fileName,
          source: label,
          url: info.url,
          urls: this.resolveUrls(info.url),
          sha1: info.sha1,
        },
        this.getDownloader(),
        { signal: hooks?.signal },
      );
      return { jarPath: this.library.objectPath(info.sha1), hash: info.sha1 };
    }
    // 没有可用的发布哈希：优先 BMCLAPI，其次官方；下载后记录实际 SHA-1/SHA-256 到资源库元数据
    this.logger.warn(`${label} 安装器没有可用的发布校验哈希（Maven 侧车文件不可用），将按 HTTPS 下载并记录实际 SHA-1`);
    const bmcl = toBmclapiUrl(info.url);
    const candidates = bmcl && this.config().mirror !== 'bmclapi' ? [bmcl, info.url] : this.resolveUrls(info.url);
    let bytes: Buffer | null = null;
    let lastError: unknown;
    for (const url of candidates) {
      try {
        bytes = await this.http.getBuffer(url, { signal: hooks?.signal, timeoutMs: 120_000, retries: 1 });
        break;
      } catch (error) {
        lastError = error;
        this.logger.warn(`下载 ${label} 安装器失败（${url}）：${errorMessage(error)}`);
      }
    }
    if (!bytes) {
      throw new LauncherError(`下载 ${label} 安装器失败：${errorMessage(lastError)}`, {
        code: 'DOWNLOAD_FAILED',
        suggestion: '请检查网络连接，或在设置中切换下载源（官方源 / BMCLAPI）后重试。',
        cause: lastError,
      });
    }
    const sha1 = hashBuffer(bytes, ['sha1']).sha1!;
    await this.library.addBuffer(bytes, { kind: 'loader_installer', name: info.fileName, source: `${label}（无发布哈希，记录实际哈希）`, algo: 'sha1' });
    await this.library.saveIndex();
    return { jarPath: this.library.objectPath(sha1), hash: sha1 };
  }

  /** 探测官方 NeoForge Maven 是否可达；不可达（或用户选择 BMCLAPI）时改写安装器内的下载地址 */
  private async neoforgeMirrorDecision(): Promise<{ rewrite: boolean; mirrorBase: string }> {
    const mirrorBase = `${BMCLAPI_BASE}/maven/`;
    if (this.config().mirror === 'bmclapi') return { rewrite: true, mirrorBase };
    try {
      await this.http.requestRaw('GET', 'https://maven.neoforged.net/releases/', undefined, { timeoutMs: 6000 });
      return { rewrite: false, mirrorBase };
    } catch {
      this.logger.warn('NeoForge 官方 Maven（maven.neoforged.net）不可达，安装器将改用 BMCLAPI 镜像下载依赖');
      return { rewrite: true, mirrorBase };
    }
  }

  /** 生成改写后的 NeoForge 安装器副本：把内嵌 version.json / install_profile.json 中的 neoforged maven 地址替换为镜像 */
  private async createMirroredNeoForgeInstaller(sourceJarPath: string, destPath: string, mirrorBase: string): Promise<void> {
    const bytes = await fsp.readFile(sourceJarPath);
    const files = unzipSync(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    const official = 'https://maven.neoforged.net/releases/';
    for (const name of ['version.json', 'install_profile.json']) {
      const data = files[name];
      if (!data) continue;
      const text = strFromU8(data);
      if (!text.includes(official)) continue;
      // BMCLAPI 对 maven 路径中未编码的 '+'（如 0.17.5+mixin.0.8.7）会重定向失败，需要写成 %2B
      const lines = text.split(official).join(mirrorBase).split(String.fromCharCode(10));
      const rewritten = lines.map((line) => (line.includes(mirrorBase) ? line.split('+').join('%2B') : line)).join(String.fromCharCode(10));
      files[name] = strToU8(rewritten);
    }
    const zipped = zipSync(files, { level: 6 });
    await fsp.mkdir(path.dirname(destPath), { recursive: true });
    await fsp.writeFile(destPath, zipped);
  }

  /**
   * 预下载 NeoForge 镜像安装器所需的依赖库到 <installDir>/libraries。
   * 安装器自身对 BMCLAPI 的 302 随机镜像/429 限流重试能力有限，这里用启动器下载器（多镜像候选 + 重试）先填好，
   * 安装器校验到文件已存在且校验和匹配时就会跳过下载。
   */
  private async preseedMirroredLibraries(mirroredJarPath: string, installDir: string, hooks?: JobHooks): Promise<void> {
    const bytes = await fsp.readFile(mirroredJarPath);
    const files = unzipSync(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    interface ArtifactEntry {
      path?: string;
      url?: string;
      sha1?: string;
      size?: number;
    }
    interface LibraryEntry {
      name?: string;
      downloads?: { artifact?: ArtifactEntry };
    }
    const wanted = new Map<string, ArtifactEntry>();
    for (const name of ['version.json', 'install_profile.json']) {
      const data = files[name];
      if (!data) continue;
      try {
        const parsed = JSON.parse(strFromU8(data)) as { libraries?: LibraryEntry[] };
        for (const lib of parsed.libraries ?? []) {
          const artifact = lib.downloads?.artifact;
          if (!artifact?.path || !artifact.url || !artifact.sha1) continue;
          if (artifact.path.includes('..') || artifact.path.startsWith('/')) continue;
          if (!artifact.url.includes('/maven/')) continue;
          if (!wanted.has(artifact.path)) wanted.set(artifact.path, artifact);
        }
      } catch {
        /* 忽略无法解析的 JSON，由安装器自行处理 */
      }
    }
    if (wanted.size === 0) return;
    const downloader = this.getDownloader();
    const entries = [...wanted.entries()];
    const sleep = (ms: number): Promise<void> =>
      new Promise((resolve, reject) => {
        if (hooks?.signal?.aborted) {
          reject(new LauncherError('已取消', { code: 'ABORTED', suggestion: '操作已取消。' }));
          return;
        }
        const timer = setTimeout(() => {
          hooks?.signal?.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        const onAbort = (): void => {
          clearTimeout(timer);
          reject(new LauncherError('已取消', { code: 'ABORTED', suggestion: '操作已取消。' }));
        };
        hooks?.signal?.addEventListener('abort', onAbort, { once: true });
      });
    let index = 0;
    for (const [relPath, artifact] of entries) {
      index += 1;
      const target = path.join(installDir, 'libraries', ...relPath.split('/'));
      let targetOk = false;
      try {
        const stat = await fsp.stat(target);
        targetOk = artifact.size !== undefined ? stat.size === artifact.size : stat.isFile();
      } catch {
        targetOk = false;
      }
      if (targetOk) continue;
      const label = path.basename(relPath);
      const primary = primaryHash({ sha1: artifact.sha1 });
      if (!primary) continue;
      const inCas = await this.library.hasObject(primary.hash, artifact.size);
      if (!inCas) {
        let lastError: unknown;
        for (let attempt = 1; attempt <= 8; attempt += 1) {
          try {
            await this.library.ensureObject(
              {
                kind: 'library',
                name: label,
                source: 'neoforge',
                url: artifact.url,
                urls: [artifact.url!],
                sha1: artifact.sha1,
                size: artifact.size,
              },
              downloader,
              { signal: hooks?.signal },
            );
            lastError = undefined;
            break;
          } catch (error) {
            lastError = error;
            if (hooks?.signal?.aborted) throw error;
            const text = errorMessage(error);
            const rateLimited = /429|Too Many/i.test(text);
            const waitMs = rateLimited ? Math.min(60_000, 10_000 + (attempt - 1) * 10_000) : Math.min(5_000, 500 * attempt);
            hooks?.onProgress?.({
              jobId: hooks?.jobId,
              phase: 'loader',
              label: rateLimited
                ? `BMCLAPI 限流，等待 ${Math.round(waitMs / 1000)}s 后重试 ${label}（${index}/${entries.length}）…`
                : `重试下载 ${label}（${index}/${entries.length}）…`,
            });
            await sleep(waitMs);
          }
        }
        if (lastError) throw lastError;
      }
      // 从 CAS 复制到安装目录（安装器会校验校验和并跳过已存在的文件）
      const casPath = this.library.objectPath(primary.hash);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      const temp = `${target}.part-${process.pid}`;
      await fsp.copyFile(casPath, temp);
      await fsp.rename(temp, target);
      hooks?.onProgress?.({
        jobId: hooks?.jobId,
        phase: 'loader',
        label: `准备 NeoForge 依赖库 ${label}（${index}/${entries.length}）`,
        done: index,
        total: entries.length,
      });
    }
    await this.library.saveIndex();
  }

  private normalizeNeoForgeUrls(json: VersionJson, mirrorBase: string): void {
    const official = 'https://maven.neoforged.net/releases/';
    const fix = (value: string | undefined): string | undefined => {
      if (!value) return value;
      return value.startsWith(mirrorBase) ? `${official}${value.slice(mirrorBase.length).replace(/%2B/g, '+')}` : value;
    };
    for (const lib of json.libraries ?? []) {
      const artifact = lib.downloads?.artifact;
      if (artifact) artifact.url = fix(artifact.url) ?? '';
      if (lib.downloads?.classifiers) {
        for (const classifier of Object.values(lib.downloads.classifiers)) {
          classifier.url = fix(classifier.url) ?? '';
        }
      }
      if (lib.url) lib.url = fix(lib.url);
    }
  }

  private async findVersionJson(installDir: string, expectedId: string, mcVersion: string): Promise<{ file: string; json: VersionJson; raw: string }> {
    const direct = path.join(installDir, 'versions', expectedId, `${expectedId}.json`);
    const candidates: string[] = [direct];
    try {
      const dirs = await fsp.readdir(path.join(installDir, 'versions'), { withFileTypes: true });
      for (const dir of dirs) {
        if (dir.isDirectory() && dir.name !== expectedId) candidates.push(path.join(installDir, 'versions', dir.name, `${dir.name}.json`));
      }
    } catch {
      /* ignore */
    }
    for (const file of candidates) {
      try {
        const raw = await fsp.readFile(file, 'utf8');
        const json = JSON.parse(raw) as VersionJson;
        if (!json.mainClass || !Array.isArray(json.libraries)) continue;
        if (json.inheritsFrom && json.inheritsFrom !== mcVersion) continue;
        if (file !== direct && expectedId && json.id !== expectedId) continue;
        return { file, json, raw };
      } catch {
        /* try next */
      }
    }
    throw new LauncherError(`加载器安装器未生成版本 JSON（期望 ID：${expectedId}）`, {
      code: 'LOADER_INSTALL_FAILED',
      suggestion: '安装器可能未完整执行；请重试，或查看 logs/launcher.log 中的安装器输出。',
    });
  }

  private async writeDummyLauncherProfiles(dir: string): Promise<void> {
    const file = path.join(dir, 'launcher_profiles.json');
    try {
      await fsp.access(file);
    } catch {
      await fsp.writeFile(file, JSON.stringify({ profiles: {} }), 'utf8');
    }
  }

  async ensureForgeClient(mcVersion: string, forgeVersion: string, hooks?: JobHooks): Promise<InstalledClientLoader> {
    const dir = this.clientInstallDir('forge', mcVersion, forgeVersion);
    const expectedId = `${mcVersion}-forge-${forgeVersion}`;
    const marker = await this.readMarker(dir);
    if (marker && marker.versionId === expectedId) {
      try {
        const found = await this.findVersionJson(dir, expectedId, mcVersion);
        return {
          type: 'forge',
          minecraft: mcVersion,
          loaderVersion: forgeVersion,
          effectiveVersionId: found.json.id,
          installDir: dir,
          versionJsonPath: found.file,
          versionJson: found.json,
          canonicalRaw: JSON.stringify(found.json),
        };
      } catch {
        /* 标记失效：重新安装 */
      }
    }
    const { json: vanilla } = await this.mojang.getVersionJson(mcVersion, { signal: hooks?.signal });
    hooks?.onProgress?.({ jobId: hooks?.jobId, phase: 'loader', label: `准备安装 Forge ${forgeVersion}（MC ${mcVersion}）…` });
    const javaPath = await this.resolveInstallerJava(vanilla, hooks);
    const info = this.forge.installerInfo(mcVersion, forgeVersion);
    const sha1 = await this.forge.fetchInstallerSha1(info);
    const { jarPath } = await this.ensureInstallerJar({ ...info, sha1 }, `Forge ${forgeVersion}`, hooks);
    await fsp.mkdir(dir, { recursive: true });
    await this.writeDummyLauncherProfiles(dir);
    await this.runInstallerJava(javaPath, ['-jar', jarPath, '--installClient', dir], dir, `Forge ${forgeVersion} 安装器`, hooks);
    const found = await this.findVersionJson(dir, expectedId, mcVersion);
    await this.writeMarker(dir, { type: 'forge', minecraft: mcVersion, loaderVersion: forgeVersion, versionId: found.json.id, installedAt: new Date().toISOString() });
    return {
      type: 'forge',
      minecraft: mcVersion,
      loaderVersion: forgeVersion,
      effectiveVersionId: found.json.id,
      installDir: dir,
      versionJsonPath: found.file,
      versionJson: found.json,
      canonicalRaw: JSON.stringify(found.json),
    };
  }

  async ensureNeoForgeClient(mcVersion: string, neoVersion: string, hooks?: JobHooks): Promise<InstalledClientLoader> {
    const dir = this.clientInstallDir('neoforge', mcVersion, neoVersion);
    const expectedId = `neoforge-${neoVersion}`;
    const mirror = await this.neoforgeMirrorDecision();
    const marker = await this.readMarker(dir);
    if (marker && marker.versionId === expectedId && (marker.urlsRewritten === true) === mirror.rewrite) {
      try {
        const found = await this.findVersionJson(dir, expectedId, mcVersion);
        const json = JSON.parse(found.raw) as VersionJson;
        if (mirror.rewrite) this.normalizeNeoForgeUrls(json, mirror.mirrorBase);
        return {
          type: 'neoforge',
          minecraft: mcVersion,
          loaderVersion: neoVersion,
          effectiveVersionId: json.id,
          installDir: dir,
          versionJsonPath: found.file,
          versionJson: json,
          canonicalRaw: JSON.stringify(json),
        };
      } catch {
        /* 重新安装 */
      }
    }
    const { json: vanilla } = await this.mojang.getVersionJson(mcVersion, { signal: hooks?.signal });
    hooks?.onProgress?.({ jobId: hooks?.jobId, phase: 'loader', label: `准备安装 NeoForge ${neoVersion}（MC ${mcVersion}）…` });
    const javaPath = await this.resolveInstallerJava(vanilla, hooks);
    const info: NeoForgeInstallerInfo = this.neoforge.installerInfo(neoVersion);
    info.sha1 = await this.neoforge.fetchInstallerSha1(info);
    const { jarPath } = await this.ensureInstallerJar({ ...info }, `NeoForge ${neoVersion}`, hooks);
    await fsp.mkdir(dir, { recursive: true });
    await this.writeDummyLauncherProfiles(dir);
    let installJar = jarPath;
    if (mirror.rewrite) {
      installJar = path.join(dir, 'neoforge-installer-mirrored.jar');
      await this.createMirroredNeoForgeInstaller(jarPath, installJar, mirror.mirrorBase);
      await this.preseedMirroredLibraries(installJar, dir, hooks);
    }
    await this.runInstallerJava(javaPath, ['-jar', installJar, '--installClient', dir], dir, `NeoForge ${neoVersion} 安装器`, hooks);
    const found = await this.findVersionJson(dir, expectedId, mcVersion);
    const json = JSON.parse(found.raw) as VersionJson;
    if (mirror.rewrite) this.normalizeNeoForgeUrls(json, mirror.mirrorBase);
    await this.writeMarker(dir, {
      type: 'neoforge',
      minecraft: mcVersion,
      loaderVersion: neoVersion,
      versionId: json.id,
      urlsRewritten: mirror.rewrite,
      installedAt: new Date().toISOString(),
    });
    return {
      type: 'neoforge',
      minecraft: mcVersion,
      loaderVersion: neoVersion,
      effectiveVersionId: json.id,
      installDir: dir,
      versionJsonPath: found.file,
      versionJson: json,
      canonicalRaw: JSON.stringify(json),
    };
  }

  // ------------------------------ 服务端安装器 ------------------------------

  /** 使用 Fabric 官方安装器把服务端安装到指定目录（生成 fabric-server-launch.jar、server.jar 与 libraries/） */
  async installFabricServer(mcVersion: string, loaderVersion: string, serverDir: string, hooks?: JobHooks): Promise<FabricServerInstallResult> {
    const { json: vanilla } = await this.mojang.getVersionJson(mcVersion, { signal: hooks?.signal });
    hooks?.onProgress?.({ jobId: hooks?.jobId, phase: 'server', label: `准备安装 Fabric 服务端（${loaderVersion}）…` });
    const javaPath = await this.resolveInstallerJava(vanilla, hooks);
    const info = await this.fabric.installerInfo();
    const { jarPath } = await this.ensureInstallerJar(info, `Fabric 安装器 ${info.versionName}`, hooks);
    await fsp.mkdir(serverDir, { recursive: true });
    await this.runInstallerJava(
      javaPath,
      ['-jar', jarPath, 'server', '-dir', serverDir, '-mcversion', mcVersion, '-loader', loaderVersion, '-downloadMinecraft'],
      serverDir,
      'Fabric 服务端安装器',
      hooks,
    );
    const launcherJar = path.join(serverDir, 'fabric-server-launch.jar');
    const serverJar = path.join(serverDir, 'server.jar');
    for (const required of [launcherJar, serverJar]) {
      try {
        await fsp.access(required);
      } catch {
        throw new LauncherError(`Fabric 服务端安装不完整：缺少 ${path.basename(required)}`, {
          code: 'LOADER_INSTALL_FAILED',
          suggestion: '请重试；也可查看 logs/launcher.log 中的安装器输出。',
        });
      }
    }
    return { installDir: serverDir, launcherJar, serverJar };
  }

  async installForgeServer(mcVersion: string, forgeVersion: string, serverDir: string, hooks?: JobHooks): Promise<ForgeServerInstallResult> {
    const { json: vanilla } = await this.mojang.getVersionJson(mcVersion, { signal: hooks?.signal });
    hooks?.onProgress?.({ jobId: hooks?.jobId, phase: 'server', label: `准备安装 Forge 服务端 ${forgeVersion}（MC ${mcVersion}）…` });
    const javaPath = await this.resolveInstallerJava(vanilla, hooks);
    const info = this.forge.installerInfo(mcVersion, forgeVersion);
    const sha1 = await this.forge.fetchInstallerSha1(info);
    const { jarPath } = await this.ensureInstallerJar({ ...info, sha1 }, `Forge ${forgeVersion}`, hooks);
    await fsp.mkdir(serverDir, { recursive: true });
    await this.runInstallerJava(javaPath, ['-jar', jarPath, '--installServer', serverDir], serverDir, `Forge ${forgeVersion} 服务端安装器`, hooks);
    const forgeDir = path.join(serverDir, 'libraries', 'net', 'minecraftforge', 'forge', `${mcVersion}-${forgeVersion}`);
    const winArgsFile = path.join(forgeDir, 'win_args.txt');
    const unixArgsFile = path.join(forgeDir, 'unix_args.txt');
    const shimJar = path.join(serverDir, `forge-${mcVersion}-${forgeVersion}-shim.jar`);
    for (const required of [winArgsFile, unixArgsFile, shimJar]) {
      try {
        await fsp.access(required);
      } catch {
        throw new LauncherError(`Forge 服务端安装不完整：缺少 ${path.basename(required)}`, {
          code: 'LOADER_INSTALL_FAILED',
          suggestion: '请重试；也可查看 logs/launcher.log 中的安装器输出。',
        });
      }
    }
    return { installDir: serverDir, shimJar, winArgsFile, unixArgsFile };
  }

  async installNeoForgeServer(mcVersion: string, neoVersion: string, serverDir: string, hooks?: JobHooks): Promise<NeoForgeServerInstallResult> {
    const { json: vanilla } = await this.mojang.getVersionJson(mcVersion, { signal: hooks?.signal });
    hooks?.onProgress?.({ jobId: hooks?.jobId, phase: 'server', label: `准备安装 NeoForge 服务端 ${neoVersion}（MC ${mcVersion}）…` });
    const javaPath = await this.resolveInstallerJava(vanilla, hooks);
    const info = this.neoforge.installerInfo(neoVersion);
    info.sha1 = await this.neoforge.fetchInstallerSha1(info);
    const { jarPath } = await this.ensureInstallerJar({ ...info }, `NeoForge ${neoVersion}`, hooks);
    const mirror = await this.neoforgeMirrorDecision();
    await fsp.mkdir(serverDir, { recursive: true });
    let installJar = jarPath;
    if (mirror.rewrite) {
      installJar = path.join(this.installsRoot, `neoforge-${neoVersion}-installer-mirrored.jar`);
      await this.createMirroredNeoForgeInstaller(jarPath, installJar, mirror.mirrorBase);
      await this.preseedMirroredLibraries(installJar, serverDir, hooks);
    }
    try {
      await this.runInstallerJava(javaPath, ['-jar', installJar, '--installServer', serverDir], serverDir, `NeoForge ${neoVersion} 服务端安装器`, hooks);
    } finally {
      if (mirror.rewrite) await fsp.rm(installJar, { force: true }).catch(() => undefined);
    }
    const neoDir = path.join(serverDir, 'libraries', 'net', 'neoforged', 'neoforge', neoVersion);
    const winArgsFile = path.join(neoDir, 'win_args.txt');
    const unixArgsFile = path.join(neoDir, 'unix_args.txt');
    for (const required of [winArgsFile, unixArgsFile]) {
      try {
        await fsp.access(required);
      } catch {
        throw new LauncherError(`NeoForge 服务端安装不完整：缺少 ${path.basename(required)}`, {
          code: 'LOADER_INSTALL_FAILED',
          suggestion: '请重试；也可查看 logs/launcher.log 中的安装器输出。',
        });
      }
    }
    return { installDir: serverDir, winArgsFile, unixArgsFile };
  }
}

export type { HashSpec };
