import { errorMessage, LauncherError } from '../errors';
import type { HttpClient } from '../net/http';
import { OFFICIAL_URLS } from '../net/mirror';

export const CF_GAME_ID_MINECRAFT = 432;
export const CF_CLASS_MODS = 6;
export const CF_CLASS_RESOURCE_PACKS = 12;

export enum CfModLoaderType {
  Forge = 1,
  Fabric = 4,
  Quilt = 5,
  NeoForge = 6,
}

export enum CfReleaseType {
  Release = 1,
  Beta = 2,
  Alpha = 3,
}

export enum CfRelationType {
  EmbeddedLibrary = 1,
  OptionalDependency = 2,
  RequiredDependency = 3,
  Tool = 4,
  Incompatible = 5,
  Include = 6,
}

export interface CfMod {
  id: number;
  gameId: number;
  name: string;
  slug: string;
  summary?: string;
  classId?: number;
  downloadCount?: number;
  links?: { websiteUrl?: string };
  logo?: { thumbnailUrl?: string | null } | null;
}

export interface CfFileHash {
  value: string;
  algo: number; // 1 = sha1, 2 = md5
}

export interface CfFileDependency {
  modId: number;
  relationType: number;
}

export interface CfFile {
  id: number;
  modId: number;
  displayName: string;
  fileName: string;
  releaseType: number;
  fileDate: string;
  fileLength: number;
  hashes: CfFileHash[];
  downloadUrl: string | null;
  gameVersions: string[];
  dependencies?: CfFileDependency[];
  isAvailable?: boolean;
}

interface CfResponse<T> {
  data: T;
}

export function cfLoaderName(loader: string): string | null {
  switch (loader) {
    case 'fabric':
      return 'Fabric';
    case 'forge':
      return 'Forge';
    case 'neoforge':
      return 'NeoForge';
    case 'quilt':
      return 'Quilt';
    default:
      return null;
  }
}

export function cfLoaderType(loader: string): number | null {
  switch (loader) {
    case 'fabric':
      return CfModLoaderType.Fabric;
    case 'forge':
      return CfModLoaderType.Forge;
    case 'neoforge':
      return CfModLoaderType.NeoForge;
    case 'quilt':
      return CfModLoaderType.Quilt;
    default:
      return null;
  }
}

export class CurseForgeClient {
  private readonly base = OFFICIAL_URLS.curseForgeApi;

  constructor(
    private readonly http: HttpClient,
    private readonly apiKey: string,
  ) {}

  get hasKey(): boolean {
    return this.apiKey.trim().length > 0;
  }

  private headers(): Record<string, string> {
    if (!this.hasKey) {
      throw new LauncherError('未配置 CurseForge API Key，无法访问 CurseForge', {
        code: 'CURSEFORGE_NO_API_KEY',
        suggestion: '请先在“设置”中填写 CurseForge API Key（x-api-key）；或改用 Modrinth 来源。',
      });
    }
    return { 'x-api-key': this.apiKey.trim(), Accept: 'application/json' };
  }

  private async request<T>(pathAndQuery: string, options?: { signal?: AbortSignal }): Promise<T> {
    try {
      const response = await this.http.getJson<CfResponse<T>>(`${this.base}${pathAndQuery}`, {
        headers: this.headers(),
        signal: options?.signal,
      });
      return response.data;
    } catch (error) {
      if (error instanceof LauncherError) {
        if (error.code === 'HTTP_ERROR' && /HTTP 403/.test(error.message)) {
          throw new LauncherError('CurseForge 拒绝了请求（HTTP 403）', {
            code: 'CURSEFORGE_FORBIDDEN',
            suggestion: '请检查 CurseForge API Key 是否正确、是否失效；也请确认该模组作者是否允许第三方下载。',
            cause: error,
          });
        }
        throw error;
      }
      throw new LauncherError(`CurseForge 请求失败：${errorMessage(error)}`, {
        code: 'CURSEFORGE_FAILED',
        suggestion: '请检查网络连接后重试。',
        cause: error,
      });
    }
  }

  async searchMods(params: {
    query?: string;
    slug?: string;
    classId?: number;
    gameVersion?: string;
    modLoaderType?: number;
    pageSize?: number;
    signal?: AbortSignal;
  }): Promise<CfMod[]> {
    const query = new URLSearchParams({
      gameId: String(CF_GAME_ID_MINECRAFT),
      classId: String(params.classId ?? CF_CLASS_MODS),
      pageSize: String(params.pageSize ?? 12),
      sortField: '2',
      sortOrder: 'desc',
    });
    if (params.query) query.set('searchFilter', params.query);
    if (params.slug) query.set('slug', params.slug);
    if (params.gameVersion) query.set('gameVersion', params.gameVersion);
    if (params.modLoaderType) query.set('modLoaderType', String(params.modLoaderType));
    const data = await this.request<CfMod[]>(`/mods/search?${query.toString()}`, { signal: params.signal });
    return Array.isArray(data) ? data : [];
  }

  async getMod(modId: number | string, options?: { signal?: AbortSignal }): Promise<CfMod> {
    return this.request<CfMod>(`/mods/${encodeURIComponent(String(modId))}`, options);
  }

  async getModBySlug(slug: string, options?: { signal?: AbortSignal }): Promise<CfMod | null> {
    const mods = await this.searchMods({ slug, pageSize: 10, signal: options?.signal });
    const lower = slug.toLowerCase();
    return mods.find((m) => m.slug?.toLowerCase() === lower) ?? null;
  }

  async listFiles(
    modId: number | string,
    params?: { gameVersion?: string; modLoaderType?: number; pageSize?: number; signal?: AbortSignal },
  ): Promise<CfFile[]> {
    const query = new URLSearchParams({ pageSize: String(params?.pageSize ?? 50) });
    if (params?.gameVersion) query.set('gameVersion', params.gameVersion);
    if (params?.modLoaderType) query.set('modLoaderType', String(params.modLoaderType));
    const data = await this.request<CfFile[]>(`/mods/${encodeURIComponent(String(modId))}/files?${query.toString()}`, {
      signal: params?.signal,
    });
    return Array.isArray(data) ? data : [];
  }

  async getFile(modId: number | string, fileId: number | string, options?: { signal?: AbortSignal }): Promise<CfFile> {
    return this.request<CfFile>(`/mods/${encodeURIComponent(String(modId))}/files/${encodeURIComponent(String(fileId))}`, options);
  }

  /** 作者未在文件信息中给出 downloadUrl 时，通过专用接口获取；被禁止分发时抛出可读错误 */
  async getDownloadUrl(modId: number | string, fileId: number | string, options?: { signal?: AbortSignal }): Promise<string> {
    try {
      const url = await this.request<string | null>(
        `/mods/${encodeURIComponent(String(modId))}/files/${encodeURIComponent(String(fileId))}/download-url`,
        options,
      );
      if (!url) throw new Error('接口未返回下载地址');
      return url;
    } catch (error) {
      if (error instanceof LauncherError) {
        throw new LauncherError('CurseForge 未提供该文件的下载地址（作者可能禁止第三方分发）', {
          code: 'CURSEFORGE_NO_DOWNLOAD',
          suggestion: '请在浏览器中打开 CurseForge 页面手动下载该文件，或改用 Modrinth 来源。',
          cause: error,
        });
      }
      throw new LauncherError('CurseForge 未提供该文件的下载地址（作者可能禁止第三方分发）', {
        code: 'CURSEFORGE_NO_DOWNLOAD',
        suggestion: '请在浏览器中打开 CurseForge 页面手动下载该文件，或改用 Modrinth 来源。',
        cause: error,
      });
    }
  }
}

export function cfFileHashes(file: CfFile): { sha1?: string; md5?: string } {
  const result: { sha1?: string; md5?: string } = {};
  for (const hash of file.hashes ?? []) {
    if (hash.algo === 1) result.sha1 = hash.value?.toLowerCase();
    if (hash.algo === 2) result.md5 = hash.value?.toLowerCase();
  }
  return result;
}
