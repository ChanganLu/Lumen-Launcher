import fsp from 'node:fs/promises';
import path from 'node:path';
import { errorMessage, LauncherError } from '../errors';
import { silentLogger, type Logger } from '../logger';
import { normalizeHash } from '../net/downloader';
import type { HttpClient } from '../net/http';
import { compareVersionNumbers, parseVersionParts } from '../versions';

/** Maven 仓库地址（Forge）；支持 BMCLAPI 镜像回退 */
export const FORGE_MAVEN_BASE = 'https://maven.minecraftforge.net';
export const FORGE_PROMOTIONS_URL = 'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json';

export interface ForgeVersionPair {
  minecraft: string;
  forge: string;
}

export interface ForgeInstallerInfo {
  fileName: string;
  url: string;
  sha1?: string;
}

interface CacheFile<T> {
  fetchedAt: string;
  data: T;
}

const CACHE_TTL_MS = 30 * 60 * 1000;

async function readCache<T>(file: string, ttlMs: number): Promise<{ data: T; stale: boolean } | null> {
  try {
    const raw = JSON.parse(await fsp.readFile(file, 'utf8')) as CacheFile<T>;
    if (!raw || raw.data === undefined) return null;
    return { data: raw.data, stale: Date.now() - Date.parse(raw.fetchedAt) > ttlMs };
  } catch {
    return null;
  }
}

async function writeCache<T>(file: string, data: T): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify({ fetchedAt: new Date().toISOString(), data } satisfies CacheFile<T>), 'utf8');
}

/**
 * Forge 元数据：版本列表来自 Forge Maven 的 maven-metadata.xml，推荐版本来自 promotions_slim.json；
 * 安装器及 SHA1 侧车来自 Maven 仓库（官方优先，失败回退 BMCLAPI）。
 */
export class ForgeService {
  private readonly http: HttpClient;
  private readonly cacheDir: string;
  private readonly logger: Logger;
  private pairsPromise: Promise<ForgeVersionPair[]> | null = null;
  private promotionsPromise: Promise<Record<string, string>> | null = null;

  constructor(http: HttpClient, cacheDir: string, logger?: Logger) {
    this.http = http;
    this.cacheDir = cacheDir;
    this.logger = logger ?? silentLogger;
  }

  private get pairsFile(): string {
    return path.join(this.cacheDir, 'forge-versions.json');
  }

  private get promotionsFile(): string {
    return path.join(this.cacheDir, 'forge-promotions.json');
  }

  async listVersionPairs(force = false): Promise<ForgeVersionPair[]> {
    if (!force && this.pairsPromise) return this.pairsPromise;
    const run = async (): Promise<ForgeVersionPair[]> => {
      const cached = await readCache<ForgeVersionPair[]>(this.pairsFile, CACHE_TTL_MS);
      if (!force && cached && !cached.stale) return cached.data;
      try {
        const { text } = await this.http.getText(`${FORGE_MAVEN_BASE}/net/minecraftforge/forge/maven-metadata.xml`);
        const pairs: ForgeVersionPair[] = [];
        const re = /<version>([^<]+)<\/version>/g;
        let match: RegExpExecArray | null;
        while ((match = re.exec(text)) !== null) {
          const full = match[1]!.trim();
          const dash = full.indexOf('-');
          if (dash <= 0) continue;
          const minecraft = full.slice(0, dash);
          const forge = full.slice(dash + 1);
          if (!/^\d+(\.\d+)*$/.test(minecraft)) continue;
          if (!/^\d/.test(forge)) continue;
          pairs.push({ minecraft, forge });
        }
        if (pairs.length === 0) throw new Error('maven-metadata.xml 中没有可用的 Forge 版本');
        await writeCache(this.pairsFile, pairs);
        return pairs;
      } catch (error) {
        if (cached) {
          this.logger.warn(`获取 Forge 版本列表失败，使用本地缓存：${errorMessage(error)}`);
          return cached.data;
        }
        if (error instanceof LauncherError) throw error;
        throw new LauncherError(`无法获取 Forge 版本列表：${errorMessage(error)}`, {
          code: 'FORGE_META_UNAVAILABLE',
          suggestion: '请检查网络连接，或在设置中切换下载源（官方源 / BMCLAPI）后重试。',
          cause: error,
        });
      }
    };
    const promise = run().finally(() => {
      this.pairsPromise = null;
    });
    this.pairsPromise = promise;
    return promise;
  }

  async promotions(): Promise<Record<string, string>> {
    if (this.promotionsPromise) return this.promotionsPromise;
    const run = async (): Promise<Record<string, string>> => {
      const cached = await readCache<Record<string, string>>(this.promotionsFile, CACHE_TTL_MS);
      if (cached && !cached.stale) return cached.data;
      try {
        const raw = await this.http.getJson<{ promos?: Record<string, string> }>(FORGE_PROMOTIONS_URL);
        const promos = raw?.promos ?? {};
        await writeCache(this.promotionsFile, promos);
        return promos;
      } catch (error) {
        if (cached) {
          this.logger.warn(`获取 Forge promotions 失败，使用本地缓存：${errorMessage(error)}`);
          return cached.data;
        }
        // promotions 只是默认版本参考，失败时返回空表由调用方回退到最新版本
        this.logger.warn(`获取 Forge promotions 失败：${errorMessage(error)}`);
        return {};
      }
    };
    const promise = run().finally(() => {
      this.promotionsPromise = null;
    });
    this.promotionsPromise = promise;
    return promise;
  }

  compareForgeVersions(a: string, b: string): number {
    const pa = parseVersionParts(a);
    const pb = parseVersionParts(b);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      const x = pa[i] ?? 0;
      const y = pb[i] ?? 0;
      if (x !== y) return x - y;
    }
    return a.localeCompare(b);
  }

  async listMcVersions(): Promise<string[]> {
    const pairs = await this.listVersionPairs();
    const seen = new Set<string>();
    const list: string[] = [];
    for (const pair of pairs) {
      if (!seen.has(pair.minecraft)) {
        seen.add(pair.minecraft);
        list.push(pair.minecraft);
      }
    }
    return list.sort((a, b) => compareVersionNumbers(b, a));
  }

  async listVersions(minecraft: string): Promise<string[]> {
    const pairs = await this.listVersionPairs();
    const versions = pairs.filter((p) => p.minecraft === minecraft).map((p) => p.forge);
    return versions.sort((a, b) => this.compareForgeVersions(b, a));
  }

  async defaultVersion(minecraft: string): Promise<string> {
    const promos = await this.promotions();
    const recommended = promos[`${minecraft}-recommended`];
    const latest = promos[`${minecraft}-latest`];
    if (recommended) return recommended;
    if (latest) return latest;
    const versions = await this.listVersions(minecraft);
    if (versions.length === 0) {
      throw new LauncherError(`Forge 暂不支持 Minecraft ${minecraft}`, {
        code: 'LOADER_UNSUPPORTED',
        suggestion: '请选择 Forge 支持的 Minecraft 版本，或改用 Fabric / NeoForge / 原版。',
      });
    }
    return versions[0]!;
  }

  async assertCompatible(minecraft: string, forgeVersion: string): Promise<void> {
    const versions = await this.listVersions(minecraft);
    if (versions.length === 0) {
      throw new LauncherError(`Forge 暂不支持 Minecraft ${minecraft}`, {
        code: 'LOADER_UNSUPPORTED',
        suggestion: '请选择 Forge 支持的 Minecraft 版本，或改用 Fabric / NeoForge / 原版。',
      });
    }
    if (!versions.includes(forgeVersion)) {
      throw new LauncherError(`Forge ${forgeVersion} 不适用于 Minecraft ${minecraft}`, {
        code: 'LOADER_INCOMPATIBLE',
        suggestion: `请改用适用于该版本的 Forge（例如 ${versions[0]}）。`,
      });
    }
  }

  installerInfo(minecraft: string, forgeVersion: string): ForgeInstallerInfo {
    const fileName = `forge-${minecraft}-${forgeVersion}-installer.jar`;
    const url = `${FORGE_MAVEN_BASE}/net/minecraftforge/forge/${minecraft}-${forgeVersion}/${fileName}`;
    return { fileName, url };
  }

  /** 通过 Maven 的 .sha1 侧车文件获取安装器校验值（失败返回 undefined） */
  async fetchInstallerSha1(info: ForgeInstallerInfo): Promise<string | undefined> {
    try {
      const { text } = await this.http.getText(`${info.url}.sha1`, { timeoutMs: 15_000 });
      const token = text.trim().split(/\s+/)[0] ?? '';
      return normalizeHash(token);
    } catch (error) {
      this.logger.warn(`获取 Forge 安装器 SHA1 失败：${errorMessage(error)}`);
      return undefined;
    }
  }
}
