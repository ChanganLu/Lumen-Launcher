import { errorMessage, LauncherError } from '../errors';
import type { Logger } from '../logger';
import { silentLogger } from '../logger';
import type { HttpClient } from '../net/http';
import { OFFICIAL_URLS } from '../net/mirror';
import type { MojangService } from '../mojang/mojangService';

export type ServerType = 'vanilla' | 'paper' | 'purpur' | 'fabric' | 'forge' | 'neoforge';

export const SERVER_TYPES: { id: ServerType; label: string; description: string; supportsMods: boolean }[] = [
  { id: 'paper', label: 'Paper', description: '高性能插件服务端（PaperMC Fill v3 API）', supportsMods: false },
  { id: 'purpur', label: 'Purpur', description: '基于 Paper 的可配置服务端（Purpur API）', supportsMods: false },
  { id: 'fabric', label: 'Fabric', description: 'Fabric 服务端（官方安装器，支持模组）', supportsMods: true },
  { id: 'forge', label: 'Forge', description: 'Forge 服务端（官方安装器，支持模组）', supportsMods: true },
  { id: 'neoforge', label: 'NeoForge', description: 'NeoForge 服务端（官方安装器，支持模组）', supportsMods: true },
  { id: 'vanilla', label: 'Vanilla 原版', description: 'Mojang 官方服务端', supportsMods: false },
];

export interface ServerDownloadInfo {
  filename: string;
  url: string;
  size?: number;
  sha1?: string;
  sha256?: string;
  md5?: string;
}

export interface ServerBuildOption {
  build: string;
  channel?: string;
  javaMajor?: number;
  download: ServerDownloadInfo;
}

export interface ServerBuildSummary {
  build: string;
  channel?: string;
}

interface FillPaperBuild {
  id: number;
  channel?: string;
  downloads?: Record<string, { name?: string; checksums?: { sha256?: string }; size?: number; url?: string }>;
}

interface FillPaperVersions {
  project?: { id?: string; name?: string };
  versions?: Record<string, string[]>;
}

interface FillPaperVersionInfo {
  version?: { id?: string; java?: { version?: { minimum?: number } } };
  builds?: number[];
}

function isReleaseLike(version: string): boolean {
  return !version.includes('-') && !version.toLowerCase().includes('snapshot') && !version.toLowerCase().includes('pre');
}

/**
 * 服务端分发源：Vanilla（Mojang）、Paper（Fill v3）、Purpur。
 * 版本解析均使用对应官方 API，并返回可用于校验的哈希信息。
 */
export class ServerProviders {
  private readonly http: HttpClient;
  private readonly mojang: MojangService;
  private readonly logger: Logger;

  constructor(options: { http: HttpClient; mojang: MojangService; logger?: Logger }) {
    this.http = options.http;
    this.mojang = options.mojang;
    this.logger = options.logger ?? silentLogger;
  }

  async listVersions(type: ServerType): Promise<string[]> {
    switch (type) {
      case 'vanilla': {
        const { manifest } = await this.mojang.getVersionManifest();
        return manifest.versions.filter((v) => v.type === 'release').map((v) => v.id);
      }
      case 'paper': {
        const data = await this.http.getJson<FillPaperVersions>(`${OFFICIAL_URLS.paperFillApi}/projects/paper`);
        const versions: string[] = [];
        for (const list of Object.values(data.versions ?? {})) {
          for (const version of list ?? []) {
            if (isReleaseLike(version) && !versions.includes(version)) versions.push(version);
          }
        }
        return versions;
      }
      case 'purpur': {
        const data = await this.http.getJson<{ versions?: string[] }>(`${OFFICIAL_URLS.purpurApi}/purpur`);
        return (data.versions ?? []).filter(isReleaseLike);
      }
      case 'fabric':
      case 'forge':
      case 'neoforge':
        throw new LauncherError(`服务端类型 ${type} 的版本列表由加载器服务提供`, {
          code: 'SERVER_TYPE_UNKNOWN',
          suggestion: '请通过 ServerManager 获取。',
        });
      default:
        throw new LauncherError(`未知的服务端类型：${String(type)}`, {
          code: 'SERVER_TYPE_UNKNOWN',
          suggestion: '请选择 Paper、Purpur、Fabric、Forge、NeoForge 或 Vanilla。',
        });
    }
  }

  async listBuilds(type: ServerType, minecraft: string): Promise<ServerBuildSummary[]> {
    if (type === 'paper') {
      const builds = await this.fetchPaperBuilds(minecraft);
      return builds.map((b) => ({ build: String(b.id), channel: b.channel }));
    }
    if (type === 'purpur') {
      const data = await this.http.getJson<{ builds?: { all?: string[]; latest?: string } }>(
        `${OFFICIAL_URLS.purpurApi}/purpur/${encodeURIComponent(minecraft)}`,
      );
      const all = [...(data.builds?.all ?? [])].reverse();
      return all.map((build) => ({ build: String(build) }));
    }
    return [];
  }

  private async fetchPaperBuilds(minecraft: string): Promise<FillPaperBuild[]> {
    const builds = await this.http.getJson<FillPaperBuild[]>(
      `${OFFICIAL_URLS.paperFillApi}/projects/paper/versions/${encodeURIComponent(minecraft)}/builds`,
    );
    if (!Array.isArray(builds)) return [];
    return builds;
  }

  private async paperJavaMajor(minecraft: string): Promise<number | undefined> {
    try {
      const info = await this.http.getJson<FillPaperVersionInfo>(
        `${OFFICIAL_URLS.paperFillApi}/projects/paper/versions/${encodeURIComponent(minecraft)}`,
      );
      return info.version?.java?.version?.minimum;
    } catch (error) {
      this.logger.warn(`无法获取 Paper ${minecraft} 的 Java 要求：${errorMessage(error)}`);
      return undefined;
    }
  }

  private async vanillaJavaMajor(minecraft: string): Promise<number | undefined> {
    try {
      const { json } = await this.mojang.getVersionJson(minecraft);
      return json.javaVersion?.majorVersion;
    } catch (error) {
      this.logger.warn(`无法获取 Minecraft ${minecraft} 的 Java 要求：${errorMessage(error)}`);
      return undefined;
    }
  }

  /**
   * 解析最终要下载的服务端文件（默认最新稳定构建），带哈希与 Java 要求。
   */
  async resolveBuild(type: ServerType, minecraft: string, build?: string): Promise<ServerBuildOption> {
    if (type === 'vanilla') {
      const { json } = await this.mojang.getVersionJson(minecraft);
      const server = json.downloads?.server;
      if (!server?.url) {
        throw new LauncherError(`Minecraft ${minecraft} 没有可用的原版服务端下载`, {
          code: 'SERVER_VERSION_UNSUPPORTED',
          suggestion: '请选择其它 Minecraft 版本。',
        });
      }
      return {
        build: 'vanilla',
        javaMajor: json.javaVersion?.majorVersion,
        download: {
          filename: `minecraft-server-${minecraft}.jar`,
          url: server.url,
          size: server.size,
          sha1: server.sha1,
        },
      };
    }
    if (type === 'paper') {
      const builds = await this.fetchPaperBuilds(minecraft);
      if (builds.length === 0) {
        throw new LauncherError(`Paper 暂不支持 Minecraft ${minecraft}`, {
          code: 'SERVER_VERSION_UNSUPPORTED',
          suggestion: '请选择 Paper 支持的版本（可在版本列表中查看），或改用 Purpur / Vanilla。',
        });
      }
      let chosen: FillPaperBuild | undefined;
      if (build) {
        chosen = builds.find((b) => String(b.id) === String(build));
        if (!chosen) {
          throw new LauncherError(`Paper ${minecraft} 不存在构建 #${build}`, {
            code: 'SERVER_BUILD_NOT_FOUND',
            suggestion: '请刷新构建列表后重新选择。',
          });
        }
      } else {
        chosen = builds.find((b) => b.channel === 'STABLE') ?? builds[0];
      }
      const download = chosen.downloads?.['server:default'] ?? Object.values(chosen.downloads ?? {})[0];
      if (!download?.url) {
        throw new LauncherError(`Paper ${minecraft} 构建 #${chosen.id} 没有可用的服务端下载`, {
          code: 'SERVER_BUILD_UNAVAILABLE',
          suggestion: '请选择其它构建或稍后重试。',
        });
      }
      return {
        build: String(chosen.id),
        channel: chosen.channel,
        javaMajor: await this.paperJavaMajor(minecraft),
        download: {
          filename: download.name ?? `paper-${minecraft}-${chosen.id}.jar`,
          url: download.url,
          size: download.size,
          sha256: download.checksums?.sha256,
        },
      };
    }
    if (type === 'purpur') {
      const info = await this.http.getJson<{ builds?: { all?: string[]; latest?: string } }>(
        `${OFFICIAL_URLS.purpurApi}/purpur/${encodeURIComponent(minecraft)}`,
      );
      const latest = info.builds?.latest;
      const buildId = build ?? latest;
      if (!buildId) {
        throw new LauncherError(`Purpur 暂不支持 Minecraft ${minecraft}`, {
          code: 'SERVER_VERSION_UNSUPPORTED',
          suggestion: '请选择 Purpur 支持的版本，或改用 Paper / Vanilla。',
        });
      }
      if (!info.builds?.all?.includes(String(buildId)) && String(buildId) !== latest) {
        throw new LauncherError(`Purpur ${minecraft} 不存在构建 #${buildId}`, {
          code: 'SERVER_BUILD_NOT_FOUND',
          suggestion: '请刷新构建列表后重新选择。',
        });
      }
      const meta = await this.http.getJson<{ md5?: string; result?: string }>(
        `${OFFICIAL_URLS.purpurApi}/purpur/${encodeURIComponent(minecraft)}/${encodeURIComponent(String(buildId))}`,
      );
      if (!meta.md5) {
        throw new LauncherError(`Purpur ${minecraft} 构建 #${buildId} 没有提供校验信息`, {
          code: 'SERVER_BUILD_UNAVAILABLE',
          suggestion: '请选择其它构建或稍后重试。',
        });
      }
      return {
        build: String(buildId),
        javaMajor: await this.vanillaJavaMajor(minecraft),
        download: {
          filename: `purpur-${minecraft}-${buildId}.jar`,
          url: `${OFFICIAL_URLS.purpurApi}/purpur/${encodeURIComponent(minecraft)}/${encodeURIComponent(String(buildId))}/download`,
          md5: meta.md5.toLowerCase(),
        },
      };
    }
    throw new LauncherError(`服务端类型 ${type} 的下载信息由加载器安装器提供`, {
      code: 'SERVER_TYPE_UNKNOWN',
      suggestion: '请通过 ServerManager 创建。',
    });
  }
}
