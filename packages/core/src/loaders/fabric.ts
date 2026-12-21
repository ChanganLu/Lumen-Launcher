import fsp from 'node:fs/promises';
import path from 'node:path';
import { errorMessage, LauncherError } from '../errors';
import type { Logger } from '../logger';
import { silentLogger } from '../logger';
import { normalizeHash } from '../net/downloader';
import type { HttpClient } from '../net/http';
import { OFFICIAL_URLS } from '../net/mirror';
import type { MojangService } from '../mojang/mojangService';
import { ensureTrailingSlash, mavenRelativePath, parseMavenName, type VersionJson } from '../mojang/versionJson';

export interface FabricLoaderEntry {
  version: string;
  stable: boolean;
}

interface LoaderListCache {
  fetchedAt: string;
  mcVersion: string;
  loaders: FabricLoaderEntry[];
}

export interface FabricServiceOptions {
  http: HttpClient;
  mojang: MojangService;
  logger?: Logger;
  cacheMaxAgeMs?: number;
}

/**
 * Fabric Meta 服务：加载器版本列表、profile JSON，并负责加载器与 MC 版本的兼容性校验。
 */
export class FabricService {
  private readonly http: HttpClient;
  private readonly mojang: MojangService;
  private readonly logger: Logger;
  private readonly cacheMaxAgeMs: number;

  constructor(options: FabricServiceOptions) {
    this.http = options.http;
    this.mojang = options.mojang;
    this.logger = options.logger ?? silentLogger;
    this.cacheMaxAgeMs = options.cacheMaxAgeMs ?? 6 * 60 * 60 * 1000;
  }

  private listCachePath(mcVersion: string): string {
    return path.join(this.mojang.loadersDir(), `fabric-${mcVersion}.json`);
  }

  private profileCachePath(mcVersion: string, loaderVersion: string): string {
    return path.join(this.mojang.loadersDir(), `fabric-${mcVersion}-${loaderVersion}.json`);
  }

  async listLoaders(mcVersion: string, options?: { force?: boolean; signal?: AbortSignal }): Promise<{ loaders: FabricLoaderEntry[]; stale: boolean }> {
    const cachePath = this.listCachePath(mcVersion);
    let cached: LoaderListCache | null = null;
    try {
      cached = JSON.parse(await fsp.readFile(cachePath, 'utf8')) as LoaderListCache;
      if (!cached || !Array.isArray(cached.loaders)) cached = null;
    } catch {
      cached = null;
    }
    if (!options?.force && cached && Date.now() - Date.parse(cached.fetchedAt) < this.cacheMaxAgeMs) {
      return { loaders: cached.loaders, stale: false };
    }
    try {
      const url = `${OFFICIAL_URLS.fabricMeta}/v2/versions/loader/${encodeURIComponent(mcVersion)}`;
      const raw = await this.http.getJson<{ loader?: { version?: string; stable?: boolean } }[]>(url, {
        signal: options?.signal,
      });
      const loaders: FabricLoaderEntry[] = [];
      for (const item of raw ?? []) {
        const version = item?.loader?.version;
        if (typeof version === 'string' && version) {
          loaders.push({ version, stable: item.loader?.stable !== false });
        }
      }
      const payload: LoaderListCache = { fetchedAt: new Date().toISOString(), mcVersion, loaders };
      await fsp.mkdir(path.dirname(cachePath), { recursive: true });
      await fsp.writeFile(cachePath, JSON.stringify(payload, null, 2), 'utf8');
      return { loaders, stale: false };
    } catch (error) {
      if (cached) {
        this.logger.warn(`获取 Fabric 加载器列表失败，使用本地缓存：${errorMessage(error)}`);
        return { loaders: cached.loaders, stale: true };
      }
      if (error instanceof LauncherError) throw error;
      throw new LauncherError(`无法获取 Fabric 加载器列表（MC ${mcVersion}）：${errorMessage(error)}`, {
        code: 'FABRIC_META_UNAVAILABLE',
        suggestion: '请检查网络连接后重试；若该版本尚无 Fabric 支持，请改用原版或其它版本。',
        cause: error,
      });
    }
  }

  async latestStableLoader(mcVersion: string): Promise<string> {
    const { loaders } = await this.listLoaders(mcVersion);
    if (loaders.length === 0) {
      throw new LauncherError(`Fabric 暂不支持 Minecraft ${mcVersion}`, {
        code: 'LOADER_UNSUPPORTED',
        suggestion: '请选择其他 Minecraft 版本，或改用原版启动。',
      });
    }
    const stable = loaders.find((l) => l.stable);
    return (stable ?? loaders[0]!).version;
  }

  /**
   * 校验加载器与 MC 版本兼容性；不兼容时抛出带建议的错误。
   */
  async assertCompatible(mcVersion: string, loaderVersion: string, options?: { signal?: AbortSignal }): Promise<void> {
    const { loaders } = await this.listLoaders(mcVersion, { signal: options?.signal });
    if (loaders.length === 0) {
      throw new LauncherError(`Fabric 暂不支持 Minecraft ${mcVersion}`, {
        code: 'LOADER_UNSUPPORTED',
        suggestion: '请选择其他 Minecraft 版本，或改用原版启动。',
      });
    }
    if (!loaders.some((l) => l.version === loaderVersion)) {
      const latest = loaders.find((l) => l.stable) ?? loaders[0]!;
      throw new LauncherError(`Fabric 加载器 ${loaderVersion} 不适用于 Minecraft ${mcVersion}`, {
        code: 'LOADER_INCOMPATIBLE',
        suggestion: `请改用适用于该版本的加载器（例如 ${latest.version}），或重新选择加载器版本。`,
      });
    }
  }

  async getProfileJson(mcVersion: string, loaderVersion: string, options?: { signal?: AbortSignal }): Promise<{ json: VersionJson; raw: string; fromCache: boolean }> {
    const cachePath = this.profileCachePath(mcVersion, loaderVersion);
    try {
      const raw = await fsp.readFile(cachePath, 'utf8');
      const cached = JSON.parse(raw) as VersionJson;
      if (cached && typeof cached.mainClass === 'string' && Array.isArray(cached.libraries)) {
        if (cached.inheritsFrom && cached.inheritsFrom !== mcVersion) {
          throw new LauncherError(`加载器 profile 与原版版本不一致（${cached.inheritsFrom} ≠ ${mcVersion}）`, {
            code: 'LOADER_INCOMPATIBLE',
            suggestion: '请重新选择加载器版本。',
          });
        }
        // 兼容早期缓存：若其中仍有缺少哈希的库，则补全哈希后重写缓存
        const needsEnrich = cached.libraries.some(
          (lib) => !(lib.sha1 || lib.sha256 || lib.sha512 || lib.md5 || lib.downloads?.artifact?.sha1) && parseMavenName(lib.name),
        );
        if (needsEnrich) {
          await this.enrichMissingLibraryHashes(cached, options?.signal);
          const canonical = JSON.stringify(cached);
          await fsp.writeFile(cachePath, canonical, 'utf8');
          return { json: cached, raw: canonical, fromCache: true };
        }
        return { json: cached, raw, fromCache: true };
      }
    } catch (error) {
      if (error instanceof LauncherError) throw error;
      /* 缓存不存在或损坏，继续下载 */
    }
    const url = `${OFFICIAL_URLS.fabricMeta}/v2/versions/loader/${encodeURIComponent(mcVersion)}/${encodeURIComponent(loaderVersion)}/profile/json`;
    let raw: string;
    let json: VersionJson;
    try {
      const result = await this.http.getText(url, { signal: options?.signal });
      raw = result.text;
      json = JSON.parse(raw) as VersionJson;
    } catch (error) {
      if (error instanceof LauncherError) throw error;
      throw new LauncherError(`无法获取 Fabric ${loaderVersion} 的 profile：${errorMessage(error)}`, {
        code: 'LOADER_PROFILE_UNAVAILABLE',
        suggestion: '请检查网络连接后重试；如果加载器版本不存在，请重新选择版本。',
        cause: error,
      });
    }
    if (!json || typeof json.mainClass !== 'string' || !Array.isArray(json.libraries)) {
      throw new LauncherError(`Fabric profile 内容不完整（MC ${mcVersion}，加载器 ${loaderVersion}）`, {
        code: 'LOADER_PROFILE_INVALID',
        suggestion: '请更换加载器版本后重试。',
      });
    }
    if (json.inheritsFrom && json.inheritsFrom !== mcVersion) {
      throw new LauncherError(`Fabric profile 声明的基础版本是 ${json.inheritsFrom}，与所选 MC ${mcVersion} 不一致`, {
        code: 'LOADER_INCOMPATIBLE',
        suggestion: '请重新选择加载器版本。',
      });
    }
    // 官方 profile JSON 中的 fabric-loader 库不带哈希；从 Maven 仓库的校验侧车文件（.sha1/.sha512/.sha256）补全
    await this.enrichMissingLibraryHashes(json, options?.signal);
    // 以补全后的内容作为规范 JSON 落盘，保证 profileSha1 与之一致
    const canonicalRaw = JSON.stringify(json);
    await fsp.mkdir(path.dirname(cachePath), { recursive: true });
    await fsp.writeFile(cachePath, canonicalRaw, 'utf8');
    return { json, raw: canonicalRaw, fromCache: false };
  }

  /**
   * 为缺少哈希的库（典型如 net.fabricmc:fabric-loader）查询 Maven 仓库的校验文件并补全哈希。
   * 若仓库未提供任何校验信息，保留原样（后续解析阶段会给出“缺少校验哈希”的可读错误）。
   */
  private async enrichMissingLibraryHashes(json: VersionJson, signal?: AbortSignal): Promise<void> {
    for (const lib of json.libraries ?? []) {
      const hasHash = Boolean(lib.sha1 || lib.sha256 || lib.sha512 || lib.md5 || lib.downloads?.artifact?.sha1);
      if (hasHash) continue;
      const maven = parseMavenName(lib.name);
      if (!maven) continue;
      const base = ensureTrailingSlash(lib.url ?? OFFICIAL_URLS.librariesBase);
      const artifactUrl = `${base}${mavenRelativePath(maven)}`;
      for (const [ext, field] of [
        ['sha1', 'sha1'],
        ['sha512', 'sha512'],
        ['sha256', 'sha256'],
      ] as const) {
        try {
          const { text } = await this.http.getText(`${artifactUrl}.${ext}`, { signal, retries: 1 });
          const token = text.trim().split(/\s+/)[0] ?? '';
          const hash = normalizeHash(token);
          if (hash && hash.length === (ext === 'sha1' ? 40 : ext === 'sha256' ? 64 : 128)) {
            (lib as { sha1?: string; sha256?: string; sha512?: string })[field] = hash;
            this.logger.info(`已从 Maven 仓库补全校验哈希：${lib.name}（${ext}=${hash.slice(0, 12)}…）`);
            break;
          }
        } catch (error) {
          this.logger.warn(`获取校验文件失败（${artifactUrl}.${ext}）：${errorMessage(error)}`);
        }
      }
    }
  }
}
