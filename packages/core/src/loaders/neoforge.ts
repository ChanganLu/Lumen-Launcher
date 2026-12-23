import fsp from 'node:fs/promises';
import path from 'node:path';
import { errorMessage, LauncherError } from '../errors';
import { silentLogger, type Logger } from '../logger';
import { normalizeHash } from '../net/downloader';
import type { HttpClient } from '../net/http';
import type { MojangService } from '../mojang/mojangService';
import { parseVersionParts } from '../versions';

export const NEOFORGE_MAVEN_RELEASES = 'https://maven.neoforged.net/releases/';

export interface NeoForgeInstallerInfo {
  fileName: string;
  url: string;
  sha1?: string;
}

interface VersionsCache {
  fetchedAt: string;
  versions: string[];
}

const CACHE_TTL_MS = 30 * 60 * 1000;

export function isNeoForgePrerelease(version: string): boolean {
  return /-(beta|alpha|rc|snapshot)/i.test(version);
}

/** NeoForge 版本号排序：按数字段比较，正式版高于同号预发布版 */
export function compareNeoForgeVersions(a: string, b: string): number {
  const pa = parseVersionParts(a);
  const pb = parseVersionParts(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x - y;
  }
  const aPre = isNeoForgePrerelease(a);
  const bPre = isNeoForgePrerelease(b);
  if (aPre !== bPre) return aPre ? -1 : 1;
  return a.localeCompare(b);
}

/**
 * 根据 NeoForge 版本号推断对应的 Minecraft 版本：
 * - 旧版方案（MC 1.20.2+ / 1.21.x）：`21.11.48` → `1.21.11`，`20.4.237` → `1.20.4`
 * - 新版方案（MC 26.x）：`26.4.1.5-beta` → `26.4.1`（前缀即 MC 版本，最后一段为构建号）
 * 需要已知 MC 版本集合来消除歧义（如 26.1 vs 26.1.2）。
 */
export function neoforgeVersionToMc(version: string, knownMcVersions: Set<string>): string | null {
  const core = version.split('-')[0] ?? version;
  const parts = core.split('.');
  if (parts.length < 3 || parts.some((p) => !/^\d+$/.test(p))) return null;
  const first = Number(parts[0]);
  if (first < 100 && parts.length >= 3) {
    const legacy = `1.${parts[0]}.${parts[1]}`;
    if (knownMcVersions.has(legacy)) return legacy;
  }
  for (let len = parts.length - 1; len >= 2; len--) {
    const candidate = parts.slice(0, len).join('.');
    if (knownMcVersions.has(candidate)) return candidate;
  }
  return null;
}

/**
 * NeoForge 元数据：版本列表来自 maven-metadata.xml（maven.neoforged.net，镜像可由 BMCLAPI 提供），
 * 安装器来自同一 Maven 仓库。
 */
export class NeoForgeService {
  private readonly http: HttpClient;
  private readonly mojang: MojangService;
  private readonly cacheDir: string;
  private readonly logger: Logger;
  private versionsPromise: Promise<string[]> | null = null;

  constructor(http: HttpClient, mojang: MojangService, cacheDir: string, logger?: Logger) {
    this.http = http;
    this.mojang = mojang;
    this.cacheDir = cacheDir;
    this.logger = logger ?? silentLogger;
  }

  private get cacheFile(): string {
    return path.join(this.cacheDir, 'neoforge-versions.json');
  }

  async listVersions(force = false): Promise<string[]> {
    if (!force && this.versionsPromise) return this.versionsPromise;
    const run = async (): Promise<string[]> => {
      let cached: VersionsCache | null = null;
      try {
        cached = JSON.parse(await fsp.readFile(this.cacheFile, 'utf8')) as VersionsCache;
        if (!Array.isArray(cached.versions)) cached = null;
      } catch {
        cached = null;
      }
      if (!force && cached && Date.now() - Date.parse(cached.fetchedAt) < CACHE_TTL_MS) return cached.versions;
      try {
        const { text } = await this.http.getText(`${NEOFORGE_MAVEN_RELEASES}net/neoforged/neoforge/maven-metadata.xml`, {
          timeoutMs: 12_000,
          retries: 1,
        });
        const versions: string[] = [];
        const re = /<version>([^<]+)<\/version>/g;
        let match: RegExpExecArray | null;
        while ((match = re.exec(text)) !== null) versions.push(match[1]!.trim());
        if (versions.length === 0) throw new Error('maven-metadata.xml 中没有 NeoForge 版本');
        await fsp.mkdir(path.dirname(this.cacheFile), { recursive: true });
        await fsp.writeFile(this.cacheFile, JSON.stringify({ fetchedAt: new Date().toISOString(), versions } satisfies VersionsCache), 'utf8');
        return versions;
      } catch (error) {
        if (cached) {
          this.logger.warn(`获取 NeoForge 版本列表失败，使用本地缓存：${errorMessage(error)}`);
          return cached.versions;
        }
        if (error instanceof LauncherError) throw error;
        throw new LauncherError(`无法获取 NeoForge 版本列表：${errorMessage(error)}`, {
          code: 'NEOFORGE_META_UNAVAILABLE',
          suggestion: '请检查网络连接，或在设置中切换下载源（官方源 / BMCLAPI）后重试。',
          cause: error,
        });
      }
    };
    const promise = run().finally(() => {
      this.versionsPromise = null;
    });
    this.versionsPromise = promise;
    return promise;
  }

  async listMcVersions(): Promise<string[]> {
    const [all, manifest] = await Promise.all([this.listVersions(), this.mojang.getVersionManifest()]);
    const known = new Set(manifest.manifest.versions.map((v) => v.id));
    const mcs = new Set<string>();
    for (const version of all) {
      const mc = neoforgeVersionToMc(version, known);
      if (mc) mcs.add(mc);
    }
    return [...mcs].sort((a, b) => {
      const pa = parseVersionParts(a);
      const pb = parseVersionParts(b);
      const len = Math.max(pa.length, pb.length);
      for (let i = 0; i < len; i++) {
        const x = pa[i] ?? 0;
        const y = pb[i] ?? 0;
        if (x !== y) return y - x;
      }
      return a.localeCompare(b);
    });
  }

  async versionsForMc(minecraft: string): Promise<string[]> {
    const [all, manifest] = await Promise.all([this.listVersions(), this.mojang.getVersionManifest()]);
    const known = new Set(manifest.manifest.versions.map((v) => v.id));
    const matching = all.filter((version) => neoforgeVersionToMc(version, known) === minecraft);
    return matching.sort((a, b) => compareNeoForgeVersions(b, a));
  }

  async defaultVersion(minecraft: string): Promise<string> {
    const versions = await this.versionsForMc(minecraft);
    if (versions.length === 0) {
      throw new LauncherError(`NeoForge 暂不支持 Minecraft ${minecraft}`, {
        code: 'LOADER_UNSUPPORTED',
        suggestion: '请选择 NeoForge 支持的 Minecraft 版本，或改用 Fabric / Forge / 原版。',
      });
    }
    const stable = versions.find((v) => !isNeoForgePrerelease(v));
    return stable ?? versions[0]!;
  }

  async assertCompatible(minecraft: string, neoVersion: string): Promise<void> {
    const versions = await this.versionsForMc(minecraft);
    if (versions.length === 0) {
      throw new LauncherError(`NeoForge 暂不支持 Minecraft ${minecraft}`, {
        code: 'LOADER_UNSUPPORTED',
        suggestion: '请选择 NeoForge 支持的 Minecraft 版本，或改用 Fabric / Forge / 原版。',
      });
    }
    if (!versions.includes(neoVersion)) {
      throw new LauncherError(`NeoForge ${neoVersion} 不适用于 Minecraft ${minecraft}`, {
        code: 'LOADER_INCOMPATIBLE',
        suggestion: `请改用适用于该版本的 NeoForge（例如 ${versions.find((v) => !isNeoForgePrerelease(v)) ?? versions[0]}）。`,
      });
    }
  }

  installerInfo(neoVersion: string): NeoForgeInstallerInfo {
    const fileName = `neoforge-${neoVersion}-installer.jar`;
    return { fileName, url: `${NEOFORGE_MAVEN_RELEASES}net/neoforged/neoforge/${neoVersion}/${fileName}` };
  }

  async fetchInstallerSha1(info: NeoForgeInstallerInfo): Promise<string | undefined> {
    try {
      const { text } = await this.http.getText(`${info.url}.sha1`, { timeoutMs: 6000, retries: 0 });
      return normalizeHash(text.trim().split(/\s+/)[0] ?? '');
    } catch {
      return undefined;
    }
  }
}
