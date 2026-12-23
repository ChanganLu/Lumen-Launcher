import { errorMessage, LauncherError } from '../errors';
import type { HttpClient } from '../net/http';
import { OFFICIAL_URLS } from '../net/mirror';

export type ModrinthProjectType = 'mod' | 'resourcepack' | 'shader' | 'modpack' | 'datapack';

export interface ModrinthSearchHit {
  project_id: string;
  slug: string;
  title: string;
  description: string;
  project_type: string;
  icon_url?: string | null;
  downloads: number;
  follows?: number;
  categories?: string[];
  versions?: string[];
  loaders?: string[];
  author?: string;
  client_side?: string | null;
  server_side?: string | null;
}

export interface ModrinthSearchResult {
  hits: ModrinthSearchHit[];
  offset: number;
  limit: number;
  total_hits: number;
}

export interface ModrinthProject {
  id: string;
  slug: string;
  title: string;
  description: string;
  project_type: string;
  icon_url?: string | null;
  downloads?: number;
  game_versions?: string[];
  loaders?: string[];
  /** 模组适用侧（required / optional / unsupported） */
  client_side?: string | null;
  server_side?: string | null;
}

export interface ModrinthVersionFile {
  id?: string;
  url: string;
  filename: string;
  primary?: boolean;
  size?: number;
  hashes?: { sha1?: string; sha512?: string };
}

export type ModrinthDependencyType = 'required' | 'optional' | 'incompatible' | 'embedded';

export interface ModrinthDependency {
  version_id?: string | null;
  project_id?: string | null;
  dependency_type: ModrinthDependencyType;
}

export interface ModrinthVersion {
  id: string;
  project_id: string;
  name: string;
  version_number: string;
  version_type: 'release' | 'beta' | 'alpha';
  game_versions: string[];
  loaders: string[];
  date_published: string;
  downloads?: number;
  files: ModrinthVersionFile[];
  dependencies?: ModrinthDependency[];
}

export interface ModrinthSearchParams {
  query: string;
  projectType?: ModrinthProjectType;
  mcVersion?: string;
  loader?: string;
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}

export class ModrinthClient {
  private readonly base = OFFICIAL_URLS.modrinthApi;

  constructor(private readonly http: HttpClient) {}

  async searchProjects(params: ModrinthSearchParams): Promise<ModrinthSearchResult> {
    const facets: string[][] = [];
    if (params.projectType) facets.push([`project_type:${params.projectType}`]);
    if (params.mcVersion) facets.push([`versions:${params.mcVersion}`]);
    if (params.loader && (params.projectType === 'mod' || params.projectType === 'modpack')) {
      facets.push([`categories:${params.loader}`]);
    }
    const query = new URLSearchParams({
      query: params.query ?? '',
      limit: String(params.limit ?? 12),
      offset: String(params.offset ?? 0),
      index: 'relevance',
    });
    if (facets.length > 0) query.set('facets', JSON.stringify(facets));
    try {
      return await this.http.getJson<ModrinthSearchResult>(`${this.base}/search?${query.toString()}`, {
        signal: params.signal,
      });
    } catch (error) {
      if (error instanceof LauncherError) throw error;
      throw new LauncherError(`Modrinth 搜索失败：${errorMessage(error)}`, {
        code: 'MODRINTH_SEARCH_FAILED',
        suggestion: '请检查网络连接后重试。',
        cause: error,
      });
    }
  }

  async getProject(idOrSlug: string, options?: { signal?: AbortSignal }): Promise<ModrinthProject> {
    try {
      return await this.http.getJson<ModrinthProject>(`${this.base}/project/${encodeURIComponent(idOrSlug)}`, {
        signal: options?.signal,
      });
    } catch (error) {
      if (error instanceof LauncherError) {
        if (error.code === 'HTTP_ERROR' && /HTTP 404/.test(error.message)) {
          throw new LauncherError(`Modrinth 上找不到项目「${idOrSlug}」`, {
            code: 'PROJECT_NOT_FOUND',
            suggestion: '请检查项目名或项目 ID 是否正确；也可以先在“添加模组”中搜索项目名。',
            cause: error,
          });
        }
        throw error;
      }
      throw new LauncherError(`获取 Modrinth 项目信息失败：${errorMessage(error)}`, {
        code: 'MODRINTH_PROJECT_FAILED',
        suggestion: '请检查网络连接后重试。',
        cause: error,
      });
    }
  }

  /**
   * 列出项目的版本；指定 mcVersion/loader 时由 Modrinth API 过滤。
   */
  async listVersions(
    projectIdOrSlug: string,
    options?: { mcVersion?: string; loader?: string; signal?: AbortSignal },
  ): Promise<ModrinthVersion[]> {
    const query = new URLSearchParams();
    if (options?.mcVersion) query.set('game_versions', JSON.stringify([options.mcVersion]));
    if (options?.loader) query.set('loaders', JSON.stringify([options.loader]));
    const suffix = query.toString() ? `?${query.toString()}` : '';
    try {
      const versions = await this.http.getJson<ModrinthVersion[]>(
        `${this.base}/project/${encodeURIComponent(projectIdOrSlug)}/version${suffix}`,
        { signal: options?.signal },
      );
      return Array.isArray(versions) ? versions : [];
    } catch (error) {
      if (error instanceof LauncherError) {
        if (error.code === 'HTTP_ERROR' && /HTTP 404/.test(error.message)) {
          throw new LauncherError(`Modrinth 上找不到项目「${projectIdOrSlug}」`, {
            code: 'PROJECT_NOT_FOUND',
            suggestion: '请检查项目名或项目 ID 是否正确。',
            cause: error,
          });
        }
        throw error;
      }
      throw new LauncherError(`获取 Modrinth 版本列表失败：${errorMessage(error)}`, {
        code: 'MODRINTH_VERSIONS_FAILED',
        suggestion: '请检查网络连接后重试。',
        cause: error,
      });
    }
  }

  async getVersion(versionId: string, options?: { signal?: AbortSignal }): Promise<ModrinthVersion> {
    try {
      return await this.http.getJson<ModrinthVersion>(`${this.base}/version/${encodeURIComponent(versionId)}`, {
        signal: options?.signal,
      });
    } catch (error) {
      if (error instanceof LauncherError) {
        if (error.code === 'HTTP_ERROR' && /HTTP 404/.test(error.message)) {
          throw new LauncherError(`Modrinth 上找不到版本「${versionId}」`, {
            code: 'VERSION_NOT_FOUND',
            suggestion: '该版本可能已被作者删除；请重新解析并选择其他版本。',
            cause: error,
          });
        }
        throw error;
      }
      throw new LauncherError(`获取 Modrinth 版本信息失败：${errorMessage(error)}`, {
        code: 'MODRINTH_VERSION_FAILED',
        suggestion: '请检查网络连接后重试。',
        cause: error,
      });
    }
  }

  async getVersionsByIds(ids: string[], options?: { signal?: AbortSignal }): Promise<ModrinthVersion[]> {
    if (ids.length === 0) return [];
    const query = new URLSearchParams({ ids: JSON.stringify(ids) });
    try {
      const versions = await this.http.getJson<ModrinthVersion[]>(`${this.base}/versions?${query.toString()}`, {
        signal: options?.signal,
      });
      return Array.isArray(versions) ? versions : [];
    } catch (error) {
      if (error instanceof LauncherError) throw error;
      throw new LauncherError(`批量获取 Modrinth 版本失败：${errorMessage(error)}`, {
        code: 'MODRINTH_VERSIONS_FAILED',
        suggestion: '请检查网络连接后重试。',
        cause: error,
      });
    }
  }
}
