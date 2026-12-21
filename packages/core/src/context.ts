import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  applyConfigPatch,
  loadConfig,
  saveConfig,
  type ConfigPatch,
  type LauncherConfig,
} from './config/config';
import { AuthService, type AccountListResult, type DeviceLoginOptions } from './auth/authService';
import type { DeviceCodeInfo } from './auth/microsoft';
import type { PublicAccount } from './auth/accountStore';
import { copyDirectory, isSubPath } from './fsutil';
import { cfLoaderName, cfLoaderType, CurseForgeClient, CF_CLASS_RESOURCE_PACKS, CF_CLASS_MODS, type CfFile, type CfMod } from './curseforge/client';
import { errorMessage, LauncherError, toUserFacingError, type UserFacingError } from './errors';
import { FabricService, type FabricLoaderEntry } from './loaders/fabric';
import {
  Installer,
  type InstallReport,
  type JobHooks,
  type ValidationReport,
} from './library/installer';
import { resolveEffectiveStrategy, describeStorage, type EffectiveStrategy } from './library/materialize';
import { ResourceLibrary, type LibraryObjectMeta, type UsageInfo } from './library/resourceLibrary';
import { recomputeUsage } from './library/usage';
import { GameLauncher, lockMatchesProfile, type LaunchHandle, type LaunchRequest } from './launch/launcher';
import { JavaService, type JavaProbe } from './launch/javaSelect';
import { silentLogger, type Logger } from './logger';
import { JavaRuntimeService } from './mojang/javaRuntime';
import { MojangService, type VersionManifest } from './mojang/mojangService';
import { ModrinthClient, type ModrinthProjectType } from './modrinth/client';
import { filterVersionsForProfile, pickPrimaryFile, sortVersionsNewestFirst, type ProjectKind, type StabilityChannel } from './modrinth/select';
import { Downloader } from './net/downloader';
import type { FetchLike } from './net/http';
import { HttpClient } from './net/http';
import { mirrorCandidates, type MirrorId } from './net/mirror';
import { detectPlatform, type PlatformInfo } from './platform';
import { ProfileStore } from './profile/profileStore';
import { ProfileResolver } from './profile/resolver';
import {
  normalizeProfile,
  normalizeRequirement,
  type LoaderType,
  type Profile,
  type Requirement,
} from './profile/schema';
import { ServerProviders, type ServerBuildSummary, type ServerType } from './server/providers';
import { ServerManager, type CreateServerInput, type ServerDetails, type ServerHooks } from './server/serverManager';

export const LAUNCHER_NAME = 'lumen-launcher';

export interface LauncherContextOptions {
  dataDir: string;
  fetchImpl?: FetchLike;
  platform?: PlatformInfo;
  logger?: Logger;
  launcherVersion?: string;
}

export interface SearchProjectsInput {
  query: string;
  kind?: ProjectKind;
  mcVersion?: string;
  loader?: string;
  source?: 'modrinth' | 'curseforge';
  limit?: number;
  signal?: AbortSignal;
}

export interface ProjectSearchHit {
  source: 'modrinth' | 'curseforge';
  id: string;
  slug: string;
  title: string;
  description: string;
  iconUrl?: string | null;
  downloads?: number;
  projectType: string;
}

export interface ProjectVersionOption {
  versionId: string;
  versionNumber: string;
  versionType: 'release' | 'beta' | 'alpha' | 'unknown';
  gameVersions: string[];
  loaders: string[];
  datePublished?: string;
  filename?: string;
  matchesProfile: boolean;
}

export interface ProjectVersionsDTO {
  project: { source: 'modrinth' | 'curseforge'; id: string; slug: string; title: string; projectType: string };
  versions: ProjectVersionOption[];
}

export interface LibraryEntryView extends LibraryObjectMeta {
  usageCount: number;
  profiles: { id: string; name: string }[];
}

export interface LibraryStats {
  totalObjects: number;
  totalBytes: number;
  usedObjects: number;
  usageComputedAt: string;
  entries: LibraryEntryView[];
}

export interface ProfilePatch {
  name?: string;
  minecraft?: string;
  loader?: { type: LoaderType; version?: string };
  mods?: Requirement[];
  resourcepacks?: Requirement[];
  java?: Partial<Profile['java']>;
  resolution?: { width: number; height: number } | null;
  storage?: { strategy: 'copy' | 'shared' };
  /** 自定义实例（游戏）目录；null 或空字符串表示恢复默认 <数据目录>/instances/<id> */
  instanceDir?: string | null;
}

export interface SwitchLibraryDirOptions {
  /** 迁移现有资源库内容（复制 library 目录）到新位置 */
  migrate?: boolean;
  newDir: string | null;
  hooks?: JobHooks;
}

export interface CreateProfileInput {
  name: string;
  id?: string;
  minecraft: string;
  loaderType?: LoaderType;
  loaderVersion?: string;
  mods?: Partial<Requirement>[];
  resourcepacks?: Partial<Requirement>[];
}

/**
 * 启动器内核上下文：聚合配置、资源库、元数据、解析器、安装器、启动器与服务端管理，
 * 并提供供 CLI / 桌面端调用的高层操作。
 */
export class LauncherContext {
  readonly dataDir: string;
  readonly platform: PlatformInfo;
  readonly logger: Logger;
  readonly launcherVersion: string;
  readonly launcherName = LAUNCHER_NAME;

  config: LauncherConfig;
  readonly http: HttpClient;
  downloader: Downloader;
  readonly library: ResourceLibrary;
  readonly mojang: MojangService;
  readonly fabric: FabricService;
  readonly modrinth: ModrinthClient;
  readonly profiles: ProfileStore;
  readonly resolver: ProfileResolver;
  readonly installer: Installer;
  readonly runtime: JavaRuntimeService;
  readonly javaService: JavaService;
  readonly gameLauncher: GameLauncher;
  readonly serverProviders: ServerProviders;
  readonly servers: ServerManager;
  readonly authService: AuthService;

  private readonly fetchImpl?: FetchLike;

  private constructor(options: LauncherContextOptions, config: LauncherConfig, http: HttpClient, downloader: Downloader, library: ResourceLibrary) {
    this.dataDir = path.resolve(options.dataDir);
    this.platform = options.platform ?? detectPlatform();
    this.logger = options.logger ?? silentLogger;
    this.launcherVersion = options.launcherVersion ?? '0.3.0';
    this.fetchImpl = options.fetchImpl;
    this.config = config;
    this.http = http;
    this.downloader = downloader;
    this.library = library;

    this.mojang = new MojangService({
      dataDir: this.dataDir,
      http: this.http,
      config: () => this.config,
      library: this.library,
      logger: this.logger,
    });
    this.fabric = new FabricService({ http: this.http, mojang: this.mojang, logger: this.logger });
    this.modrinth = new ModrinthClient(this.http);
    this.profiles = new ProfileStore(this.dataDir, this.logger);
    this.resolver = new ProfileResolver({
      mojang: this.mojang,
      fabric: this.fabric,
      modrinth: this.modrinth,
      getCurseForge: () => this.curseForge,
      library: this.library,
      platform: this.platform,
      logger: this.logger,
    });
    this.installer = new Installer({
      dataDir: this.dataDir,
      library: this.library,
      mojang: this.mojang,
      resolver: this.resolver,
      store: this.profiles,
      getDownloader: () => this.downloader,
      config: () => this.config,
      resolveUrls: (url) => this.urls(url),
      logger: this.logger,
    });
    this.runtime = new JavaRuntimeService({
      dataDir: this.dataDir,
      mojang: this.mojang,
      library: this.library,
      http: this.http,
      getDownloader: () => this.downloader,
      resolveUrls: (url) => this.urls(url),
      platformKey: this.platform.runtimePlatformKey,
      javaExecutableName: this.platform.javaExecutableName,
      logger: this.logger,
    });
    this.javaService = new JavaService({
      config: () => this.config,
      runtime: this.runtime,
      platform: this.platform,
      logger: this.logger,
    });
    this.authService = new AuthService({
      dataDir: this.dataDir,
      http: this.http,
      config: () => this.config,
      logger: this.logger,
    });
    this.gameLauncher = new GameLauncher({
      dataDir: this.dataDir,
      library: this.library,
      store: this.profiles,
      installer: this.installer,
      fabric: this.fabric,
      javaService: this.javaService,
      config: () => this.config,
      platform: this.platform,
      launcherVersion: this.launcherVersion,
      launcherName: this.launcherName,
      resolveAuth: () => this.authService.resolveLaunchAuth(),
      logger: this.logger,
    });
    this.serverProviders = new ServerProviders({ http: this.http, mojang: this.mojang, logger: this.logger });
    this.servers = new ServerManager({
      dataDir: this.dataDir,
      library: this.library,
      providers: this.serverProviders,
      getDownloader: () => this.downloader,
      resolveUrls: (url) => this.urls(url),
      logger: this.logger,
    });
  }

  get curseForge(): CurseForgeClient {
    return new CurseForgeClient(this.http, this.config.curseForgeApiKey);
  }

  private createDownloader(): Downloader {
    return new Downloader({
      fetchImpl: this.fetchImpl,
      concurrency: this.config.download.concurrency,
      retriesPerUrl: this.config.download.retriesPerUrl,
      retryDelayMs: this.config.download.retryDelayMs,
      userAgent: `LumenLauncher/${this.launcherVersion} (Minecraft Java Edition launcher)`,
      logger: this.logger,
    });
  }

  static async open(options: LauncherContextOptions): Promise<LauncherContext> {
    const dataDir = path.resolve(options.dataDir);
    await fsp.mkdir(dataDir, { recursive: true });
    const config = await loadConfig(dataDir);
    const library = new ResourceLibrary(dataDir, config.libraryDir);
    await library.loadIndex();
    const http = new HttpClient({
      mirror: () => contextRef.config.mirror,
      fetchImpl: options.fetchImpl,
      userAgent: `LumenLauncher/${options.launcherVersion ?? '0.3.0'} (Minecraft Java Edition launcher)`,
      logger: options.logger,
    });
    // 通过闭包让 HttpClient 动态读取最新配置中的镜像设置
    let contextRef!: LauncherContext;
    const downloader = new Downloader({
      fetchImpl: options.fetchImpl,
      concurrency: config.download.concurrency,
      retriesPerUrl: config.download.retriesPerUrl,
      retryDelayMs: config.download.retryDelayMs,
      userAgent: `LumenLauncher/${options.launcherVersion ?? '0.3.0'} (Minecraft Java Edition launcher)`,
      logger: options.logger,
    });
    contextRef = new LauncherContext(options, config, http, downloader, library);
    return contextRef;
  }

  /** 当前镜像偏好下的候选 URL（镜像优先，另一源作为回退） */
  urls(url: string): string[] {
    return mirrorCandidates(url, this.config.mirror);
  }

  async updateConfig(patch: ConfigPatch): Promise<LauncherConfig> {
    const previousLibraryDir = this.config.libraryDir;
    const next = applyConfigPatch(this.config, patch);
    await saveConfig(this.dataDir, next);
    this.config = next;
    this.downloader = this.createDownloader();
    if ((next.libraryDir ?? null) !== (previousLibraryDir ?? null)) {
      // 资源库根目录变化：切换并重新加载对应目录的索引（不删除旧目录中的任何对象）
      await this.library.setRoot(next.libraryDir);
    }
    return next;
  }

  /**
   * 切换资源库目录（可同时迁移现有内容）：把旧 library 目录内容复制到新位置（或恢复默认），
   * 然后更新配置并切换资源库根目录。旧目录中的文件不会被删除。
   */
  async switchLibraryDir(options: SwitchLibraryDirOptions): Promise<{ config: LauncherConfig; migrated: boolean; files: number; bytes: number }> {
    const currentRoot = this.library.root;
    const defaultRoot = path.join(this.dataDir, 'library');
    const targetRoot = options.newDir && options.newDir.trim() ? path.resolve(options.newDir.trim()) : defaultRoot;
    if (path.resolve(currentRoot) !== targetRoot && isSubPath(currentRoot, targetRoot)) {
      throw new LauncherError('新的资源库目录不能是当前资源库目录的子目录', {
        code: 'LIBRARY_DIR_INVALID',
        suggestion: '请选择其它目录（例如另一个磁盘上的文件夹）。',
      });
    }
    let files = 0;
    let bytes = 0;
    let migrated = false;
    if (path.resolve(currentRoot) !== targetRoot && options.migrate) {
      options.hooks?.onProgress?.({ jobId: options.hooks?.jobId, phase: 'library', label: '正在迁移资源库文件…' });
      const result = await copyDirectory(currentRoot, targetRoot, {
        signal: options.hooks?.signal,
        onProgress: (p) => {
          options.hooks?.onProgress?.({
            jobId: options.hooks?.jobId,
            phase: 'library',
            label: '正在迁移资源库文件…',
            done: p.files,
            bytesDone: p.bytes,
          });
        },
      });
      files = result.files;
      bytes = result.bytes;
      migrated = true;
      options.hooks?.onProgress?.({
        jobId: options.hooks?.jobId,
        phase: 'library',
        label: `资源库已迁移：${result.files} 个文件（${(result.bytes / 1048576).toFixed(1)} MB）`,
        done: result.files,
        total: result.files,
        bytesDone: result.bytes,
        bytesTotal: result.bytes,
      });
    }
    const libraryDir = targetRoot === defaultRoot ? null : targetRoot;
    const config = await this.updateConfig({ libraryDir });
    return { config, migrated, files, bytes };
  }

  /** 读取 Profile 当前生效的实例目录 */
  async getInstanceDir(profileId: string): Promise<string> {
    const profile = await this.profiles.get(profileId);
    return this.installer.layout(profile).root;
  }

  // ---------------------------------------------------------------------------
  // 正版账号（Microsoft 设备码登录）
  // ---------------------------------------------------------------------------

  async listAccounts(): Promise<AccountListResult> {
    return this.authService.listAccounts();
  }

  async startMsDeviceCode(options?: { signal?: AbortSignal }): Promise<DeviceCodeInfo> {
    return this.authService.startDeviceCode(options);
  }

  async completeMsDeviceLogin(info: DeviceCodeInfo, options?: DeviceLoginOptions): Promise<PublicAccount> {
    return this.authService.completeDeviceLogin(info, options);
  }

  async refreshAccount(id: string): Promise<PublicAccount> {
    return this.authService.refreshAccount(id);
  }

  async setActiveAccount(id: string | null): Promise<AccountListResult> {
    return this.authService.setActiveAccount(id);
  }

  async removeAccount(id: string): Promise<AccountListResult> {
    return this.authService.removeAccount(id);
  }

  async describeActiveAccount() {
    return this.authService.describeActiveAccount();
  }

  // ---------------------------------------------------------------------------
  // 元数据查询
  // ---------------------------------------------------------------------------

  async listVersions(options?: { force?: boolean; signal?: AbortSignal }): Promise<{ latest: VersionManifest['latest']; versions: VersionManifest['versions']; stale: boolean; fetchedAt: string }> {
    const result = await this.mojang.getVersionManifest({ force: options?.force, signal: options?.signal });
    return { latest: result.manifest.latest, versions: result.manifest.versions, stale: result.stale, fetchedAt: result.fetchedAt };
  }

  async listFabricLoaders(minecraft: string, options?: { force?: boolean }): Promise<{ loaders: FabricLoaderEntry[]; stale: boolean }> {
    return this.fabric.listLoaders(minecraft, { force: options?.force });
  }

  async detectJavas(): Promise<JavaProbe[]> {
    return this.javaService.discover();
  }

  async listProvisionedRuntimes() {
    return this.runtime.listProvisioned();
  }

  // ---------------------------------------------------------------------------
  // Profile 管理
  // ---------------------------------------------------------------------------

  async listProfiles(): Promise<{ profiles: Profile[]; errors: { file: string; message: string }[] }> {
    return this.profiles.listWithErrors();
  }

  async getProfile(id: string): Promise<Profile> {
    return this.profiles.get(id);
  }

  async createProfile(input: CreateProfileInput, hooks?: JobHooks): Promise<Profile> {
    const name = (input.name ?? '').trim();
    if (!name) {
      throw new LauncherError('配置名称不能为空', { code: 'PROFILE_INVALID', suggestion: '请输入配置名称。' });
    }
    const id = await this.profiles.allocateId(name, input.id);
    const loaderType = input.loaderType ?? 'vanilla';
    const profile = normalizeProfile(
      {
        name,
        minecraft: input.minecraft,
        loader: { type: loaderType, version: loaderType === 'vanilla' ? undefined : input.loaderVersion },
        mods: input.mods ?? [],
        resourcepacks: input.resourcepacks ?? [],
        java: { extraArgs: [] },
        storage: { strategy: 'copy' },
      },
      { id },
    );
    await this.profiles.save(profile);
    try {
      return await this.installer.resolveProfile(id, hooks);
    } catch (error) {
      await this.installer.updateUsage();
      throw error;
    }
  }

  async updateProfile(id: string, patch: ProfilePatch, hooks?: JobHooks): Promise<Profile> {
    const existing = await this.profiles.get(id);
    const structural =
      (patch.minecraft !== undefined && patch.minecraft !== existing.minecraft) ||
      (patch.loader !== undefined && (patch.loader.type !== existing.loader.type || (patch.loader.version ?? undefined) !== (existing.loader.version ?? undefined))) ||
      patch.mods !== undefined ||
      patch.resourcepacks !== undefined;
    const merged = {
      ...existing,
      name: patch.name !== undefined ? patch.name : existing.name,
      minecraft: patch.minecraft !== undefined ? patch.minecraft : existing.minecraft,
      loader: patch.loader !== undefined ? patch.loader : existing.loader,
      mods: patch.mods !== undefined ? patch.mods : existing.mods,
      resourcepacks: patch.resourcepacks !== undefined ? patch.resourcepacks : existing.resourcepacks,
      java: patch.java !== undefined ? { ...existing.java, ...patch.java } : existing.java,
      resolution: patch.resolution !== undefined ? patch.resolution : existing.resolution,
      storage: patch.storage !== undefined ? patch.storage : existing.storage,
      instanceDir: patch.instanceDir !== undefined ? (patch.instanceDir ?? undefined) : existing.instanceDir,
      locked: structural ? undefined : existing.locked,
    };
    const next = normalizeProfile(merged, { id });
    await this.profiles.save(next);
    if (!structural) return this.profiles.get(id);
    try {
      return await this.installer.resolveProfile(id, hooks);
    } catch (error) {
      await this.installer.updateUsage();
      throw error;
    }
  }

  async deleteProfile(id: string): Promise<void> {
    await this.profiles.delete(id);
    await this.installer.updateUsage();
  }

  async resolveProfile(id: string, hooks?: JobHooks): Promise<Profile> {
    return this.installer.resolveProfile(id, hooks);
  }

  async installProfile(id: string, options?: { forceResolve?: boolean } & JobHooks): Promise<InstallReport> {
    return this.installer.installProfile(id, options);
  }

  async validateInstance(id: string, hooks?: JobHooks): Promise<ValidationReport> {
    const profile = await this.profiles.get(id);
    return this.installer.validateInstance(profile, hooks);
  }

  async launchProfile(id: string, request?: LaunchRequest): Promise<LaunchHandle> {
    return this.gameLauncher.launch(id, request);
  }

  storageInfo(profile: Profile): { requested: 'copy' | 'shared'; effective: EffectiveStrategy; note?: string } {
    return describeStorage(profile, this.config);
  }

  async addRequirement(profileId: string, kind: ProjectKind, input: Partial<Requirement>, hooks?: JobHooks): Promise<Profile> {
    const existing = await this.profiles.get(profileId);
    const listKey = kind === 'mod' ? 'mods' : 'resourcepacks';
    const list = existing[listKey];
    const requirement = normalizeRequirement(input, kind);
    const duplicate = list.some((item) => {
      if (item.source !== requirement.source) return false;
      const a = (item.projectId ?? item.project).toLowerCase();
      const b = (requirement.projectId ?? requirement.project).toLowerCase();
      return a === b || item.project.toLowerCase() === requirement.project.toLowerCase();
    });
    if (duplicate) {
      throw new LauncherError(`「${requirement.title ?? requirement.project}」已经在${kind === 'mod' ? '模组' : '资源包'}列表中`, {
        code: 'DUPLICATE_REQUIREMENT',
        suggestion: '如需修改版本，请展开该条目的手动覆盖。',
      });
    }
    return this.updateProfile(profileId, { [listKey]: [...list, requirement] }, hooks);
  }

  async removeRequirement(profileId: string, kind: ProjectKind, index: number, hooks?: JobHooks): Promise<Profile> {
    const existing = await this.profiles.get(profileId);
    const listKey = kind === 'mod' ? 'mods' : 'resourcepacks';
    const list = existing[listKey];
    if (index < 0 || index >= list.length) {
      throw new LauncherError('要移除的条目不存在', { code: 'REQUIREMENT_NOT_FOUND', suggestion: '请刷新配置后重试。' });
    }
    return this.updateProfile(profileId, { [listKey]: list.filter((_, i) => i !== index) }, hooks);
  }

  async setRequirementOverride(
    profileId: string,
    kind: ProjectKind,
    index: number,
    override: { mode: 'auto'; channel?: StabilityChannel } | { mode: 'pinned'; versionId: string; versionNumber?: string },
    hooks?: JobHooks,
  ): Promise<Profile> {
    const existing = await this.profiles.get(profileId);
    const listKey = kind === 'mod' ? 'mods' : 'resourcepacks';
    const list = existing[listKey];
    if (index < 0 || index >= list.length) {
      throw new LauncherError('要覆盖的条目不存在', { code: 'REQUIREMENT_NOT_FOUND', suggestion: '请刷新配置后重试。' });
    }
    const current = list[index]!;
    let updated: Requirement;
    if (override.mode === 'pinned') {
      updated = {
        source: current.source,
        project: current.project,
        projectId: current.projectId,
        title: current.title,
        mode: 'pinned',
        pinnedVersionId: override.versionId,
        pinnedVersionNumber: override.versionNumber,
      };
    } else {
      updated = {
        source: current.source,
        project: current.project,
        projectId: current.projectId,
        title: current.title,
        mode: 'auto',
        channel: override.channel ?? 'release',
      };
    }
    const next = list.map((item, i) => (i === index ? updated : item));
    return this.updateProfile(profileId, { [listKey]: next }, hooks);
  }

  // ---------------------------------------------------------------------------
  // 模组 / 资源包检索（UI 与 CLI 共用）
  // ---------------------------------------------------------------------------

  async searchProjects(input: SearchProjectsInput): Promise<ProjectSearchHit[]> {
    const kind = input.kind ?? 'mod';
    const source = input.source ?? 'modrinth';
    const limit = input.limit ?? 12;
    if (source === 'curseforge') {
      const cf = this.curseForge;
      cf.hasKey; // 未配置 key 时下方请求会抛出带建议的错误
      const mods = await cf.searchMods({
        query: input.query,
        classId: kind === 'resourcepack' ? CF_CLASS_RESOURCE_PACKS : CF_CLASS_MODS,
        gameVersion: input.mcVersion,
        modLoaderType: kind === 'mod' && input.loader ? cfLoaderType(input.loader) ?? undefined : undefined,
        pageSize: limit,
        signal: input.signal,
      });
      return mods.map((mod: CfMod) => ({
        source: 'curseforge' as const,
        id: String(mod.id),
        slug: mod.slug,
        title: mod.name,
        description: mod.summary ?? '',
        iconUrl: mod.logo?.thumbnailUrl ?? null,
        downloads: mod.downloadCount,
        projectType: kind,
      }));
    }
    const result = await this.modrinth.searchProjects({
      query: input.query,
      projectType: kind as ModrinthProjectType,
      mcVersion: input.mcVersion,
      loader: input.loader,
      limit,
      signal: input.signal,
    });
    return result.hits.map((hit) => ({
      source: 'modrinth' as const,
      id: hit.project_id,
      slug: hit.slug,
      title: hit.title,
      description: hit.description,
      iconUrl: hit.icon_url ?? null,
      downloads: hit.downloads,
      projectType: hit.project_type,
    }));
  }

  /**
   * 列出一个项目的全部版本（供“展开手动覆盖”使用），并标记哪些版本匹配当前 Profile。
   */
  async listProjectVersions(input: {
    source: 'modrinth' | 'curseforge';
    project: string;
    kind?: ProjectKind;
    mcVersion: string;
    loader?: LoaderType;
    signal?: AbortSignal;
  }): Promise<ProjectVersionsDTO> {
    const kind = input.kind ?? 'mod';
    const loaderName = input.loader && input.loader !== 'vanilla' ? input.loader : undefined;
    if (input.source === 'curseforge') {
      const cf = this.curseForge;
      const numeric = /^\d+$/.test(input.project);
      const mod = numeric ? await cf.getMod(input.project, { signal: input.signal }) : await cf.getModBySlug(input.project, { signal: input.signal });
      if (!mod) {
        throw new LauncherError(`CurseForge 上找不到项目「${input.project}」`, {
          code: 'PROJECT_NOT_FOUND',
          suggestion: '请确认项目 slug 是否正确，以及 CurseForge API Key 是否有效。',
        });
      }
      const files = await cf.listFiles(mod.id, { gameVersion: input.mcVersion, modLoaderType: kind === 'mod' && loaderName ? cfLoaderType(loaderName) ?? undefined : undefined, pageSize: 50, signal: input.signal });
      const cfLoader = loaderName ? cfLoaderName(loaderName) : null;
      const versions: ProjectVersionOption[] = files
        .sort((a, b) => Date.parse(b.fileDate) - Date.parse(a.fileDate))
        .map((file: CfFile) => {
          const gameVersions = file.gameVersions ?? [];
          const matchesProfile =
            gameVersions.includes(input.mcVersion) &&
            (kind !== 'mod' || !cfLoader || gameVersions.some((v) => v.toLowerCase() === cfLoader.toLowerCase()));
          return {
            versionId: String(file.id),
            versionNumber: file.displayName || file.fileName,
            versionType: file.releaseType === 1 ? 'release' : file.releaseType === 2 ? 'beta' : file.releaseType === 3 ? 'alpha' : 'unknown',
            gameVersions,
            loaders: cfLoader ? [cfLoader] : [],
            datePublished: file.fileDate,
            filename: file.fileName,
            matchesProfile,
          };
        });
      return {
        project: { source: 'curseforge', id: String(mod.id), slug: mod.slug, title: mod.name, projectType: kind },
        versions,
      };
    }
    const project = await this.modrinth.getProject(input.project, { signal: input.signal });
    const all = sortVersionsNewestFirst(await this.modrinth.listVersions(project.id, { signal: input.signal }));
    const matching = new Set(
      filterVersionsForProfile(all, { mcVersion: input.mcVersion, loader: loaderName, projectKind: kind }).map((v) => v.id),
    );
    const versions: ProjectVersionOption[] = all.map((version) => ({
      versionId: version.id,
      versionNumber: version.version_number,
      versionType: version.version_type,
      gameVersions: version.game_versions,
      loaders: version.loaders,
      datePublished: version.date_published,
      filename: pickPrimaryFile(version)?.filename,
      matchesProfile: matching.has(version.id),
    }));
    return {
      project: { source: 'modrinth', id: project.id, slug: project.slug, title: project.title, projectType: project.project_type },
      versions,
    };
  }

  // ---------------------------------------------------------------------------
  // 资源库与引用计数（仅展示，不自动清理）
  // ---------------------------------------------------------------------------

  async libraryStats(): Promise<LibraryStats> {
    const index = await this.library.loadIndex();
    const usage: UsageInfo = await this.library.loadUsage();
    const entries: LibraryEntryView[] = Object.values(index.objects)
      .map((meta) => {
        const entry = usage.usage[meta.hash];
        return { ...meta, usageCount: entry?.count ?? 0, profiles: entry?.profiles ?? [] };
      })
      .sort((a, b) => a.kind.localeCompare(b.kind) || (b.size ?? 0) - (a.size ?? 0));
    const totalBytes = entries.reduce((sum, e) => sum + (e.size ?? 0), 0);
    return {
      totalObjects: entries.length,
      totalBytes,
      usedObjects: entries.filter((e) => e.usageCount > 0).length,
      usageComputedAt: usage.computedAt,
      entries,
    };
  }

  /**
   * 重建索引：扫描磁盘对象修复索引元数据，并重新扫描全部 Profile 计算展示用引用计数。
   * 不会删除任何资源文件，也不执行自动清理。
   */
  async rebuildIndex(): Promise<{ rebuild: Awaited<ReturnType<ResourceLibrary['rebuildIndex']>>; usage: UsageInfo }> {
    const rebuild = await this.library.rebuildIndex();
    // 尽力补全缺失的资源索引对象，使资源计数完整（不删除任何东西）
    const { profiles } = await this.profiles.listWithErrors();
    for (const profile of profiles) {
      if (!profile.locked) continue;
      const info = profile.locked.minecraft.assetIndex;
      if (!(await this.library.hasObject(info.sha1))) {
        try {
          await this.mojang.getAssetIndex(info);
        } catch (error) {
          this.logger.warn(`重建索引时无法重新获取资源索引 ${info.id}：${errorMessage(error)}`);
        }
      }
    }
    const computation = await recomputeUsage(profiles, this.library, true);
    await this.library.saveIndex(true);
    return { rebuild, usage: computation.info };
  }

  // ---------------------------------------------------------------------------
  // 服务端
  // ---------------------------------------------------------------------------

  serverVersions(type: ServerType): Promise<string[]> {
    return this.servers.listVersions(type);
  }

  serverBuilds(type: ServerType, minecraft: string): Promise<ServerBuildSummary[]> {
    return this.servers.listBuilds(type, minecraft);
  }

  listServers(): Promise<ServerDetails[]> {
    return this.servers.list();
  }

  getServer(id: string): Promise<ServerDetails> {
    return this.servers.get(id);
  }

  createServer(input: CreateServerInput, hooks?: ServerHooks): Promise<ServerDetails> {
    return this.servers.create(input, hooks);
  }

  acceptServerEula(id: string, confirmation: { confirmed: boolean }): Promise<ServerDetails> {
    return this.servers.acceptEula(id, confirmation);
  }

  /** 把内部错误转为 UI 友好的结构 */
  static toUserFacing(error: unknown): UserFacingError {
    return toUserFacingError(error);
  }
}

export { lockMatchesProfile };
