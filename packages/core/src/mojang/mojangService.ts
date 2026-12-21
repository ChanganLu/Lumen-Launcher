import fsp from 'node:fs/promises';
import path from 'node:path';
import type { LauncherConfig } from '../config/config';
import { errorMessage, LauncherError } from '../errors';
import type { ResourceLibrary } from '../library/resourceLibrary';
import { silentLogger, type Logger } from '../logger';
import { hashBuffer, type HashAlgo } from '../net/downloader';
import type { HttpClient } from '../net/http';
import { OFFICIAL_URLS } from '../net/mirror';
import type { AssetIndex, AssetIndexInfo, VersionJson } from './versionJson';

export interface VersionManifestEntry {
  id: string;
  type: string;
  url: string;
  time: string;
  releaseTime: string;
  sha1: string;
  complianceLevel?: number;
}

export interface VersionManifest {
  latest: { release: string; snapshot: string };
  versions: VersionManifestEntry[];
}

export interface JavaRuntimeManifestEntry {
  manifest: { sha1: string; size: number; url: string };
  version: { name: string; released: string };
  availability?: { group: number; progress: number };
}

export type JavaRuntimeManifest = Record<string, Record<string, JavaRuntimeManifestEntry[]>>;

export interface JavaRuntimeFileManifest {
  files: Record<string, JavaRuntimeFileEntry>;
}

export interface JavaRuntimeFileEntry {
  type: 'file' | 'directory' | 'link';
  executable?: boolean;
  downloads?: {
    raw: { sha1: string; size: number; url: string };
    lzma?: { sha1: string; size: number; url: string };
  };
  target?: string;
}

export interface MojangServiceOptions {
  dataDir: string;
  http: HttpClient;
  config: () => LauncherConfig;
  library: ResourceLibrary;
  logger?: Logger;
}

interface CacheMeta {
  fetchedAt: string;
}

/**
 * Mojang 元数据访问：版本清单、版本 JSON、资源索引、Java 运行时清单。
 * 所有内容本地缓存并校验 SHA1；网络失败时回退到已有缓存。
 */
export class MojangService {
  private readonly dataDir: string;
  private readonly http: HttpClient;
  private readonly config: () => LauncherConfig;
  private readonly library: ResourceLibrary;
  private readonly logger: Logger;
  private manifestPromise: Promise<{ manifest: VersionManifest; stale: boolean; fetchedAt: string }> | null = null;

  constructor(options: MojangServiceOptions) {
    this.dataDir = options.dataDir;
    this.http = options.http;
    this.config = options.config;
    this.library = options.library;
    this.logger = options.logger ?? silentLogger;
  }

  get metaDir(): string {
    return path.join(this.dataDir, 'meta');
  }

  get versionManifestPath(): string {
    return path.join(this.metaDir, 'version_manifest_v2.json');
  }

  private get versionManifestMetaPath(): string {
    return path.join(this.metaDir, 'version_manifest_v2.meta.json');
  }

  versionsDir(): string {
    return path.join(this.metaDir, 'versions');
  }

  assetIndexesDir(): string {
    return path.join(this.metaDir, 'asset_indexes');
  }

  loadersDir(): string {
    return path.join(this.metaDir, 'loaders');
  }

  private get jreManifestPath(): string {
    return path.join(this.metaDir, 'jre_manifest.json');
  }

  private async readManifestCache(): Promise<{ manifest: VersionManifest; fetchedAt: string } | null> {
    try {
      const manifest = JSON.parse(await fsp.readFile(this.versionManifestPath, 'utf8')) as VersionManifest;
      if (!manifest || !Array.isArray(manifest.versions)) return null;
      let fetchedAt = new Date(0).toISOString();
      try {
        const meta = JSON.parse(await fsp.readFile(this.versionManifestMetaPath, 'utf8')) as CacheMeta;
        if (meta.fetchedAt) fetchedAt = meta.fetchedAt;
      } catch {
        /* 无侧车文件时以文件 mtime 作为抓取时间 */
        const stat = await fsp.stat(this.versionManifestPath);
        fetchedAt = stat.mtime.toISOString();
      }
      return { manifest, fetchedAt };
    } catch {
      return null;
    }
  }

  async getVersionManifest(options?: { force?: boolean; signal?: AbortSignal }): Promise<{ manifest: VersionManifest; stale: boolean; fetchedAt: string }> {
    if (!options?.force && this.manifestPromise) return this.manifestPromise;
    const run = async (): Promise<{ manifest: VersionManifest; stale: boolean; fetchedAt: string }> => {
      const cached = await this.readManifestCache();
      const ttlMs = this.config().manifestCacheMinutes * 60_000;
      if (!options?.force && cached && Date.now() - Date.parse(cached.fetchedAt) < ttlMs) {
        return { manifest: cached.manifest, stale: false, fetchedAt: cached.fetchedAt };
      }
      try {
        const manifest = await this.http.getJson<VersionManifest>(OFFICIAL_URLS.versionManifest, { signal: options?.signal });
        if (!manifest || !Array.isArray(manifest.versions) || !manifest.latest) {
          throw new Error('版本清单格式不正确');
        }
        const fetchedAt = new Date().toISOString();
        await fsp.mkdir(this.metaDir, { recursive: true });
        await fsp.writeFile(this.versionManifestPath, JSON.stringify(manifest), 'utf8');
        await fsp.writeFile(this.versionManifestMetaPath, JSON.stringify({ fetchedAt } satisfies CacheMeta), 'utf8');
        return { manifest, stale: false, fetchedAt };
      } catch (error) {
        if (cached) {
          this.logger.warn(`获取版本清单失败，使用本地缓存：${errorMessage(error)}`);
          return { manifest: cached.manifest, stale: true, fetchedAt: cached.fetchedAt };
        }
        if (error instanceof LauncherError) throw error;
        throw new LauncherError(`无法获取 Minecraft 版本清单：${errorMessage(error)}`, {
          code: 'MANIFEST_UNAVAILABLE',
          suggestion: '请检查网络连接，或在设置中切换下载源（官方源 / BMCLAPI）后重试。',
          cause: error,
        });
      }
    };
    const promise = run().finally(() => {
      this.manifestPromise = null;
    });
    this.manifestPromise = promise;
    return promise;
  }

  async getVersionEntry(versionId: string, options?: { force?: boolean }): Promise<VersionManifestEntry> {
    const { manifest } = await this.getVersionManifest({ force: options?.force });
    const entry = manifest.versions.find((v) => v.id === versionId);
    if (!entry) {
      throw new LauncherError(`版本列表中找不到 Minecraft ${versionId}`, {
        code: 'VERSION_NOT_FOUND',
        suggestion: '请刷新版本列表并确认版本号是否正确（例如 26.4.1、1.21.11）。',
      });
    }
    return entry;
  }

  /**
   * 获取并校验版本 JSON（按清单中的 SHA1 校验），缓存到 meta/versions/<id>.json 并登记到资源库。
   */
  async getVersionJson(versionId: string, options?: { signal?: AbortSignal }): Promise<{ json: VersionJson; entry: VersionManifestEntry; path: string; fromCache: boolean }> {
    const entry = await this.getVersionEntry(versionId);
    const cachePath = path.join(this.versionsDir(), `${versionId}.json`);
    const expectedSha1 = entry.sha1.toLowerCase();

    try {
      const cached = await fsp.readFile(cachePath);
      const actual = hashBuffer(cached, ['sha1']).sha1;
      if (actual === expectedSha1) {
        const json = JSON.parse(cached.toString('utf8')) as VersionJson;
        await this.registerCasObject(cached, 'version_json', versionId, expectedSha1);
        return { json, entry, path: cachePath, fromCache: true };
      }
      this.logger.warn(`本地缓存的版本 JSON 校验失败，重新下载：${versionId}`);
    } catch {
      /* 缓存不存在，继续下载 */
    }

    let buffer: Buffer;
    try {
      buffer = await this.http.getBuffer(entry.url, { signal: options?.signal });
    } catch (error) {
      if (error instanceof LauncherError) throw error;
      throw new LauncherError(`无法下载 Minecraft ${versionId} 的版本 JSON：${errorMessage(error)}`, {
        code: 'VERSION_JSON_UNAVAILABLE',
        suggestion: '请检查网络连接，或在设置中切换下载源后重试。',
        cause: error,
      });
    }
    const actual = hashBuffer(buffer, ['sha1']).sha1;
    if (actual !== expectedSha1) {
      throw new LauncherError(`Minecraft ${versionId} 版本 JSON 校验失败`, {
        code: 'HASH_MISMATCH',
        suggestion: '文件可能在下载过程中损坏或镜像内容不一致，请重试或切换下载源。',
        details: { expected: expectedSha1, actual },
      });
    }
    await fsp.mkdir(this.versionsDir(), { recursive: true });
    await fsp.writeFile(cachePath, buffer);
    await this.registerCasObject(buffer, 'version_json', versionId, expectedSha1);
    return { json: JSON.parse(buffer.toString('utf8')) as VersionJson, entry, path: cachePath, fromCache: false };
  }

  async getAssetIndex(info: AssetIndexInfo, options?: { signal?: AbortSignal }): Promise<{ index: AssetIndex; path: string; sha1: string; fromCache: boolean }> {
    const expectedSha1 = info.sha1.toLowerCase();
    const cachePath = path.join(this.assetIndexesDir(), `${info.id}.json`);
    try {
      const cached = await fsp.readFile(cachePath);
      if (hashBuffer(cached, ['sha1']).sha1 === expectedSha1) {
        const index = JSON.parse(cached.toString('utf8')) as AssetIndex;
        await this.registerCasObject(cached, 'asset_index', `assets/indexes/${info.id}.json`, expectedSha1);
        return { index, path: cachePath, sha1: expectedSha1, fromCache: true };
      }
      this.logger.warn(`本地缓存的资源索引校验失败，重新下载：${info.id}`);
    } catch {
      /* 继续下载 */
    }
    const buffer = await this.http.getBuffer(info.url, { signal: options?.signal });
    const actual = hashBuffer(buffer, ['sha1']).sha1;
    if (actual !== expectedSha1) {
      throw new LauncherError(`资源索引 ${info.id} 校验失败`, {
        code: 'HASH_MISMATCH',
        suggestion: '请重试或切换下载源。',
        details: { expected: expectedSha1, actual },
      });
    }
    await fsp.mkdir(this.assetIndexesDir(), { recursive: true });
    await fsp.writeFile(cachePath, buffer);
    await this.registerCasObject(buffer, 'asset_index', `assets/indexes/${info.id}.json`, expectedSha1);
    return { index: JSON.parse(buffer.toString('utf8')) as AssetIndex, path: cachePath, sha1: expectedSha1, fromCache: false };
  }

  async getJavaRuntimeManifest(options?: { signal?: AbortSignal }): Promise<JavaRuntimeManifest> {
    try {
      const raw = await fsp.readFile(this.jreManifestPath, 'utf8');
      const parsed = JSON.parse(raw) as JavaRuntimeManifest;
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      /* 重新下载 */
    }
    const manifest = await this.http.getJson<JavaRuntimeManifest>(OFFICIAL_URLS.javaRuntimeManifest, { signal: options?.signal });
    await fsp.mkdir(this.metaDir, { recursive: true });
    await fsp.writeFile(this.jreManifestPath, JSON.stringify(manifest), 'utf8');
    return manifest;
  }

  private async registerCasObject(buffer: Buffer, kind: 'version_json' | 'asset_index', name: string, expectedSha1: string): Promise<void> {
    try {
      if (await this.library.hasObject(expectedSha1, buffer.byteLength)) return;
      await this.library.addBuffer(buffer, { kind, name, algo: 'sha1' as HashAlgo });
    } catch (error) {
      this.logger.warn(`登记资源库对象失败（${name}）：${errorMessage(error)}`);
    }
  }
}
