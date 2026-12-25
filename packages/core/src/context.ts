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
import { inspectImportBytes, inspectImportMetadata, pickLibraryFileName, type ImportInspection, type ImportKind } from './importer/inspect';
import { loadPackFormatTable } from './importer/packFormats';
import { cfLoaderName, cfLoaderType, CurseForgeClient, CF_CLASS_RESOURCE_PACKS, CF_CLASS_MODS, type CfFile, type CfMod } from './curseforge/client';
import { errorMessage, LauncherError, toUserFacingError, type UserFacingError } from './errors';
import { FabricService, type FabricLoaderEntry } from './loaders/fabric';
import { ForgeService } from './loaders/forge';
import { LoaderInstallerService } from './loaders/installer';
import { NeoForgeService } from './loaders/neoforge';
import {
  Installer,
  type InstallReport,
  type JobHooks,
  type JobProgress,
  type ValidationReport,
} from './library/installer';
import { resolveEffectiveStrategy, describeStorage, type EffectiveStrategy } from './library/materialize';
import { ResourceLibrary, type LibraryObjectMeta, type UsageInfo } from './library/resourceLibrary';
import { recomputeUsage } from './library/usage';
import {
  WorldBackupStore,
  WorldStore,
  generateWorldBackupId,
  normalizeManualSeed,
  sanitizeWorldFolderName,
  worldDirHasLevelDat,
  worldRecordId,
  type WorldBackupRecord,
  type WorldBackupView,
  type WorldImportOptions,
  type WorldImportResult,
  type WorldRecord,
  type WorldView,
} from './library/worlds';
import { readLevelDatInfo } from './library/worldNbt';
import { GameLauncher, lockMatchesProfile, type LaunchHandle, type LaunchRequest } from './launch/launcher';
import { JavaService, type JavaProbe } from './launch/javaSelect';
import { silentLogger, type Logger } from './logger';
import { JavaRuntimeService } from './mojang/javaRuntime';
import { MojangService, type VersionManifest } from './mojang/mojangService';
import { ModrinthClient, type ModrinthProjectType } from './modrinth/client';
import { gameVersionMatch, pickPrimaryFile, sortVersionsNewestFirst, versionProfileMatch, type GameVersionMatch, type ProjectKind, type StabilityChannel } from './modrinth/select';
import { Downloader } from './net/downloader';
import type { FetchLike } from './net/http';
import { HttpClient } from './net/http';
import { mirrorCandidates, type MirrorId } from './net/mirror';
import { detectPlatform, type PlatformInfo } from './platform';
import { ProfileStore } from './profile/profileStore';
import { ProfileResolver } from './profile/resolver';
import {
  modSideFromModrinth,
  normalizeProfile,
  normalizeRequirement,
  type LoaderType,
  type ModSide,
  type Profile,
  type Requirement,
} from './profile/schema';
import { ServerProviders, type ServerBuildSummary, type ServerType } from './server/providers';
import {
  ServerManager,
  type CreateServerInput,
  type ServerDetails,
  type ServerHooks,
} from './server/serverManager';
import {
  ServerRunner,
  type ServerProcessInfo,
  type StartServerOptions,
  type StopServerOptions,
} from './server/serverRunner';
import type { ServerConfigPatch } from './server/serverConfig';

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
  side?: ModSide;
}

export interface ProjectVersionOption {
  versionId: string;
  versionNumber: string;
  versionType: 'release' | 'beta' | 'alpha' | 'unknown';
  gameVersions: string[];
  loaders: string[];
  datePublished?: string;
  filename?: string;
  /** 是否与当前 Profile 匹配（加载器匹配且游戏版本为精确或同大版本族） */
  matchesProfile: boolean;
  /** 游戏版本匹配级别：exact（精确）/ major（同大版本族，如 26.4 → 26.4.1）/ none（不匹配，仍可手动强制选择） */
  matchLevel?: GameVersionMatch;
  /** 加载器是否匹配（资源包恒为 true；不匹配的版本仍可手动强制选择） */
  loaderMatch?: boolean;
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

export interface ImportProfileToServerInput {
  profileId: string;
  /** 新服务端名称（默认「<配置名> 服务端」） */
  name?: string;
  /** 兼容旧调用：强制保留的仅客户端模组（匹配 project / projectId / source:project / title / 本地 modId） */
  forceKeep?: string[];
  /** 显式选择“保留”的模组（匹配规则同上；仅客户端模组被选中时视为强制保留） */
  keepMods?: string[];
  /** 显式选择“不保留”的模组（非客户端模组会被排除；仅客户端模组默认即不保留） */
  excludeMods?: string[];
}

export interface ImportProfileToServerResult {
  server: ServerDetails;
  importedMods: string[];
  forcedKeptMods: string[];
  skippedClientMods: { title: string; project: string; projectId?: string }[];
  /** 非仅客户端、但被用户显式选择为“不保留”的模组 */
  excludedMods: { title: string; project: string; projectId?: string }[];
  skippedResourcepacks: number;
  failedMods: { title: string; message: string; suggestion?: string }[];
}

export interface WorldScanResult {
  scanned: number;
  added: number;
  updated: number;
  worlds: WorldView[];
}

export interface WorldBackupOptions {
  /** 来源正在运行时仍强制备份（UI/CLI 必须先向用户说明风险并得到确认） */
  allowRunning?: boolean;
  /** 手动输入的种子（level.dat 未包含种子/解析失败时；会校验并保存为世界记录的手动种子，用于本次备份） */
  manualSeed?: string;
  signal?: AbortSignal;
  jobId?: string;
  onProgress?: (progress: JobProgress) => void;
}

/** 资源库中可供导入到 Profile / 服务端的模组或资源包对象 */
export interface LibraryFileCandidate {
  hash: string;
  algo: string;
  size: number;
  name?: string;
  source?: string;
  addedAt: string;
  verified?: boolean;
  side?: ModSide;
  modId?: string;
  version?: string;
  format?: string;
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
  readonly forge: ForgeService;
  readonly neoforge: NeoForgeService;
  readonly loaderInstaller: LoaderInstallerService;
  readonly modrinth: ModrinthClient;
  readonly profiles: ProfileStore;
  readonly resolver: ProfileResolver;
  readonly installer: Installer;
  readonly runtime: JavaRuntimeService;
  readonly javaService: JavaService;
  readonly gameLauncher: GameLauncher;
  readonly serverProviders: ServerProviders;
  readonly servers: ServerManager;
  readonly serverRunner: ServerRunner;
  private readonly worldStore: WorldStore;
  private readonly worldBackupStore: WorldBackupStore;
  readonly authService: AuthService;

  private readonly fetchImpl?: FetchLike;

  private constructor(options: LauncherContextOptions, config: LauncherConfig, http: HttpClient, downloader: Downloader, library: ResourceLibrary) {
    this.dataDir = path.resolve(options.dataDir);
    this.platform = options.platform ?? detectPlatform();
    this.logger = options.logger ?? silentLogger;
    this.launcherVersion = options.launcherVersion ?? '1.0.0';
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
    this.forge = new ForgeService(this.http, this.mojang.loadersDir(), this.logger);
    this.neoforge = new NeoForgeService(this.http, this.mojang, this.mojang.loadersDir(), this.logger);
    this.modrinth = new ModrinthClient(this.http);
    this.profiles = new ProfileStore(this.dataDir, this.logger);
    this.resolver = new ProfileResolver({
      mojang: this.mojang,
      fabric: this.fabric,
      forge: this.forge,
      neoforge: this.neoforge,
      getLoaderInstaller: () => this.loaderInstaller,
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
    this.loaderInstaller = new LoaderInstallerService({
      dataDir: this.dataDir,
      http: this.http,
      library: this.library,
      mojang: this.mojang,
      fabric: this.fabric,
      forge: this.forge,
      neoforge: this.neoforge,
      javaService: () => this.javaService,
      getDownloader: () => this.downloader,
      resolveUrls: (url) => this.urls(url),
      config: () => this.config,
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
      forge: this.forge,
      neoforge: this.neoforge,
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
      resolver: this.resolver,
      loaderInstaller: () => this.loaderInstaller,
      fabric: this.fabric,
      forge: this.forge,
      neoforge: this.neoforge,
      mojang: this.mojang,
      logger: this.logger,
    });
    this.serverRunner = new ServerRunner({
      servers: this.servers,
      javaService: () => this.javaService,
      platform: this.platform,
      logger: this.logger,
    });
    this.worldStore = new WorldStore(() => this.library.root);
    this.worldBackupStore = new WorldBackupStore(() => this.library.root);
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
      userAgent: `LumenLauncher/${options.launcherVersion ?? '1.0.0'} (Minecraft Java Edition launcher)`,
      logger: options.logger,
    });
    // 通过闭包让 HttpClient 动态读取最新配置中的镜像设置
    let contextRef!: LauncherContext;
    const downloader = new Downloader({
      fetchImpl: options.fetchImpl,
      concurrency: config.download.concurrency,
      retriesPerUrl: config.download.retriesPerUrl,
      retryDelayMs: config.download.retryDelayMs,
      userAgent: `LumenLauncher/${options.launcherVersion ?? '1.0.0'} (Minecraft Java Edition launcher)`,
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

  // ---------------------------------------------------------------------------
  // 本地文件导入（模组 / 资源包）
  // ---------------------------------------------------------------------------

  /** 检查本地模组/资源包文件与当前配置的兼容性（不写入任何内容） */
  async inspectImport(profileId: string, kind: ImportKind, filePath: string): Promise<{ inspection: ImportInspection; filePath: string; filename: string }> {
    const profile = await this.profiles.get(profileId);
    const filename = path.basename(filePath);
    let bytes: Buffer;
    try {
      bytes = await fsp.readFile(filePath);
    } catch (error) {
      throw new LauncherError(`无法读取文件：${filePath}（${errorMessage(error)}）`, {
        code: 'IMPORT_FILE_NOT_FOUND',
        suggestion: '请确认文件路径存在且可读取。',
        cause: error,
      });
    }
    const packFormats = kind === 'resourcepack' ? await loadPackFormatTable(this.dataDir, profile.minecraft, this.http, this.logger) : {};
    const inspection = inspectImportBytes(bytes, filename, kind, { minecraft: profile.minecraft, loader: profile.loader, environment: 'client' }, packFormats);
    return { inspection, filePath, filename };
  }

  /**
   * 导入本地模组/资源包到 Profile：先做版本/加载器检查，不匹配时默认拒绝；force=true 时强制导入
   * （启动时若确实不匹配，由游戏/加载器报错）。文件本体保存在内容寻址资源库中。
   */
  async importLocalFile(
    profileId: string,
    kind: ImportKind,
    filePath: string,
    options?: { force?: boolean } & JobHooks,
  ): Promise<{ profile: Profile; inspection: ImportInspection }> {
    const profile = await this.profiles.get(profileId);
    if (kind === 'mod' && profile.loader.type === 'vanilla') {
      throw new LauncherError('原版配置不能导入模组', {
        code: 'LOADER_REQUIRED',
        suggestion: '请先在“游戏与加载器”中把加载器改为 Fabric / Forge / NeoForge，再导入模组；资源包不受此限制。',
      });
    }
    const { inspection, filename } = await this.inspectImport(profileId, kind, filePath);
    if (!inspection.compatible && !options?.force) {
      throw new LauncherError(`无法导入「${filename}」：${inspection.reasons.join('；') || '文件与当前配置不兼容'}`, {
        code: 'IMPORT_INCOMPATIBLE',
        suggestion:
          '可确认后选择“强制导入”（启动时若确实不匹配将由游戏/加载器报错）；或更换匹配当前 Minecraft 版本与加载器的文件，或调整配置的版本/加载器后重试。',
        details: { reasons: inspection.reasons, inspection },
      });
    }
    let bytes: Buffer;
    try {
      bytes = await fsp.readFile(filePath);
    } catch (error) {
      throw new LauncherError(`无法读取文件：${filePath}（${errorMessage(error)}）`, {
        code: 'IMPORT_FILE_NOT_FOUND',
        suggestion: '请确认文件路径存在且可读取。',
        cause: error,
      });
    }
    await this.library.addBuffer(bytes, {
      kind: kind === 'mod' ? 'mod' : 'resourcepack',
      name: filename,
      source: 'local',
      side: kind === 'mod' ? inspection.side ?? 'unknown' : undefined,
      modId: inspection.modId,
      version: inspection.version,
      format: inspection.format,
    });
    await this.library.saveIndex();
    const requirement = this.buildLocalRequirement(kind, inspection, filename);
    try {
      const updated = await this.addRequirement(profileId, kind, requirement, options);
      return { profile: updated, inspection };
    } catch (error) {
      // 重复条目等失败：不留下未知的临时状态（资源库对象保留，不会自动删除）
      throw error;
    }
  }

  /** 由导入检查结果构造 source='local' 的需求（文件本体已在资源库中） */
  private buildLocalRequirement(kind: ImportKind, inspection: ImportInspection, filename: string): Partial<Requirement> {
    const baseName = filename.replace(/\.[^.]+$/, '') || filename;
    const project = `local:${inspection.modId ?? baseName}`;
    return {
      source: 'local',
      project,
      title: inspection.name ?? (kind === 'resourcepack' ? baseName : filename),
      mode: 'pinned',
      pinnedVersionId: inspection.sha1,
      pinnedVersionNumber: inspection.version ?? 'local',
      local: {
        filename,
        sha1: inspection.sha1,
        sha512: inspection.sha512,
        size: inspection.size,
        format: inspection.format,
        modId: inspection.modId,
        version: inspection.version,
        ...(kind === 'mod' ? { side: inspection.side ?? 'unknown' } : {}),
        allowIncompatible: !inspection.compatible,
        reasons: inspection.reasons,
      },
    };
  }

  // ---------------------------------------------------------------------------
  // 资源库导入（按内容寻址从资源库直接选模组/资源包；与本地文件导入共用检查规则）
  // ---------------------------------------------------------------------------

  /** 补全/更新资源库对象的模组元数据（side / modId / version / format）；返回资源库索引是否有改动 */
  private async annotateLibraryMeta(meta: LibraryObjectMeta, inspection: ImportInspection): Promise<boolean> {
    const patch: Partial<LibraryObjectMeta> = {};
    if (inspection.kind === 'mod' && meta.side === undefined) {
      patch.side = inspection.recognized ? inspection.side ?? 'unknown' : 'unknown';
    }
    if (inspection.modId && meta.modId === undefined) patch.modId = inspection.modId;
    if (inspection.version && meta.version === undefined) patch.version = inspection.version;
    if (inspection.format && inspection.format !== 'unknown' && meta.format === undefined) patch.format = inspection.format;
    if (Object.keys(patch).length === 0) return false;
    await this.library.registerObject({ ...meta, ...patch });
    return true;
  }

  /** 读取资源库中指定类型的对象并检查类型；不存在/类型不符时抛可读错误 */
  private async readLibraryObject(kind: ImportKind, hash: string): Promise<{ meta: LibraryObjectMeta; bytes: Buffer }> {
    const index = await this.library.loadIndex();
    const clean = hash.trim().toLowerCase();
    const meta = index.objects[clean] ?? Object.values(index.objects).find((o) => o.hash.toLowerCase() === clean);
    if (!meta) {
      throw new LauncherError(`资源库中找不到对象：${hash}`, {
        code: 'LIBRARY_OBJECT_NOT_FOUND',
        suggestion: '请刷新资源库列表后重试；对象可能已被手动删除。',
      });
    }
    if (meta.kind !== kind) {
      throw new LauncherError(`资源库对象「${meta.name ?? meta.hash.slice(0, 12)}」不是${kind === 'mod' ? '模组' : '资源包'}（类型：${meta.kind}）`, {
        code: 'LIBRARY_KIND_MISMATCH',
        suggestion: `请选择类型为${kind === 'mod' ? '模组' : '资源包'}的资源库对象。`,
      });
    }
    let bytes: Buffer;
    try {
      bytes = await this.library.readObjectBuffer(meta.hash);
    } catch (error) {
      throw new LauncherError(`资源库对象文件缺失：${meta.name ?? meta.hash}（${errorMessage(error)}）`, {
        code: 'LIBRARY_OBJECT_MISSING',
        suggestion: '请运行“重建索引”检查资源库，或重新导入该文件。',
        cause: error,
      });
    }
    return { meta, bytes };
  }

  /** 读取资源库中模组/资源包对象的元数据；旧对象缺少 side 时读取文件补充（不删除任何对象） */
  private async enrichModMeta(meta: LibraryObjectMeta): Promise<LibraryObjectMeta> {
    if (meta.kind !== 'mod' || meta.side !== undefined) return meta;
    try {
      const bytes = await this.library.readObjectBuffer(meta.hash);
      const inspection = inspectImportMetadata(bytes, meta.name ?? `${meta.hash.slice(0, 12)}.jar`, 'mod');
      if (inspection.recognized) {
        const patch: Partial<LibraryObjectMeta> = {
          side: inspection.side ?? 'unknown',
          ...(meta.modId ? {} : inspection.modId ? { modId: inspection.modId } : {}),
          ...(meta.version ? {} : inspection.version ? { version: inspection.version } : {}),
          ...(meta.format ? {} : inspection.format && inspection.format !== 'unknown' ? { format: inspection.format } : {}),
        };
        await this.library.registerObject({ ...meta, ...patch });
        return { ...meta, ...patch };
      }
      await this.library.registerObject({ ...meta, side: 'unknown' });
      return { ...meta, side: 'unknown' };
    } catch {
      return meta;
    }
  }

  /** 列出资源库中可导入的模组或资源包对象（模组会标注适用侧：client/server/both/unknown） */
  async listLibraryFiles(kind: ImportKind): Promise<LibraryFileCandidate[]> {
    const index = await this.library.loadIndex();
    let dirty = false;
    const list: LibraryFileCandidate[] = [];
    for (const original of Object.values(index.objects)) {
      if (original.kind !== kind) continue;
      let meta = original;
      if (kind === 'mod' && meta.side === undefined) {
        meta = await this.enrichModMeta(meta);
        dirty = true;
      }
      list.push({
        hash: meta.hash,
        algo: meta.algo,
        size: meta.size,
        name: meta.name,
        source: meta.source,
        addedAt: meta.addedAt,
        verified: meta.verified,
        ...(kind === 'mod' ? { side: meta.side ?? 'unknown' } : {}),
        modId: meta.modId,
        version: meta.version,
        format: meta.format,
      });
    }
    if (dirty) await this.library.saveIndex();
    list.sort((a, b) => b.addedAt.localeCompare(a.addedAt) || (a.name ?? '').localeCompare(b.name ?? ''));
    return list;
  }

  /** 把本地文件导入资源库（不关联任何 Profile/服务端）；自动识别模组或资源包并记录适用侧/元数据 */
  async importFileToLibrary(filePath: string): Promise<{ hash: string; kind: ImportKind; filename: string; inspection: ImportInspection }> {
    const filename = path.basename(filePath);
    let bytes: Buffer;
    try {
      bytes = await fsp.readFile(filePath);
    } catch (error) {
      throw new LauncherError(`无法读取文件：${filePath}（${errorMessage(error)}）`, {
        code: 'IMPORT_FILE_NOT_FOUND',
        suggestion: '请确认文件路径存在且可读取。',
        cause: error,
      });
    }
    let kind: ImportKind = 'mod';
    let inspection = inspectImportMetadata(bytes, filename, 'mod');
    if (!inspection.recognized) {
      const rpInspection = inspectImportMetadata(bytes, filename, 'resourcepack');
      if (rpInspection.recognized) {
        kind = 'resourcepack';
        inspection = rpInspection;
      } else {
        throw new LauncherError(`无法识别「${filename}」为模组或资源包`, {
          code: 'IMPORT_UNRECOGNIZED',
          suggestion:
            '模组文件（.jar/.zip）需要包含 fabric.mod.json / quilt.mod.json / META-INF/mods.toml / META-INF/neoforge.mods.toml / mcmod.info；资源包（.zip）需要包含 pack.mcmeta。',
        });
      }
    }
    const hash = await this.library.addBuffer(bytes, {
      kind,
      name: filename,
      source: 'local',
      side: kind === 'mod' ? inspection.side ?? 'unknown' : undefined,
      modId: inspection.modId,
      version: inspection.version,
      format: inspection.format,
    });
    await this.library.saveIndex();
    return { hash, kind, filename, inspection };
  }

  /** 检查资源库中的模组/资源包与当前 Profile 的兼容性（不写入 Profile） */
  async inspectLibraryImport(
    profileId: string,
    kind: ImportKind,
    hash: string,
  ): Promise<{ inspection: ImportInspection; filename: string; hash: string }> {
    const profile = await this.profiles.get(profileId);
    if (kind === 'mod' && profile.loader.type === 'vanilla') {
      throw new LauncherError('原版配置不能导入模组', {
        code: 'LOADER_REQUIRED',
        suggestion: '请先在“游戏与加载器”中把加载器改为 Fabric / Forge / NeoForge，再导入模组；资源包不受此限制。',
      });
    }
    const { meta, bytes } = await this.readLibraryObject(kind, hash);
    const provisional = meta.name && /\.(jar|zip|mcpack)$/i.test(meta.name) ? meta.name : `${meta.hash.slice(0, 12)}.${kind === 'mod' ? 'jar' : 'zip'}`;
    const packFormats = kind === 'resourcepack' ? await loadPackFormatTable(this.dataDir, profile.minecraft, this.http, this.logger) : {};
    const baseInspection = inspectImportBytes(
      bytes,
      provisional,
      kind,
      { minecraft: profile.minecraft, loader: profile.loader, environment: 'client' },
      packFormats,
    );
    const filename = pickLibraryFileName(meta, baseInspection);
    const inspection: ImportInspection = { ...baseInspection, filename };
    const changed = await this.annotateLibraryMeta(meta, inspection);
    if (changed || meta.side === undefined) await this.library.saveIndex();
    return { inspection, filename, hash: meta.hash };
  }

  /** 从资源库导入模组/资源包到 Profile（与本地文件导入一致：不兼容默认拒绝，需 force 强制导入） */
  async importLibraryObject(
    profileId: string,
    kind: ImportKind,
    hash: string,
    options?: { force?: boolean } & JobHooks,
  ): Promise<{ profile: Profile; inspection: ImportInspection }> {
    const profile = await this.profiles.get(profileId);
    if (kind === 'mod' && profile.loader.type === 'vanilla') {
      throw new LauncherError('原版配置不能导入模组', {
        code: 'LOADER_REQUIRED',
        suggestion: '请先在“游戏与加载器”中把加载器改为 Fabric / Forge / NeoForge，再导入模组；资源包不受此限制。',
      });
    }
    const { meta, bytes } = await this.readLibraryObject(kind, hash);
    const provisional = meta.name && /\.(jar|zip|mcpack)$/i.test(meta.name) ? meta.name : `${meta.hash.slice(0, 12)}.${kind === 'mod' ? 'jar' : 'zip'}`;
    const packFormats = kind === 'resourcepack' ? await loadPackFormatTable(this.dataDir, profile.minecraft, this.http, this.logger) : {};
    const baseInspection = inspectImportBytes(
      bytes,
      provisional,
      kind,
      { minecraft: profile.minecraft, loader: profile.loader, environment: 'client' },
      packFormats,
    );
    const filename = pickLibraryFileName(meta, baseInspection);
    const inspection: ImportInspection = { ...baseInspection, filename };
    await this.annotateLibraryMeta(meta, inspection);
    if (!inspection.compatible && !options?.force) {
      await this.library.saveIndex();
      throw new LauncherError(`无法导入「${filename}」：${inspection.reasons.join('；') || '文件与当前配置不兼容'}`, {
        code: 'IMPORT_INCOMPATIBLE',
        suggestion:
          '可确认后选择“强制导入”（启动时若确实不匹配将由游戏/加载器报错）；或更换匹配当前 Minecraft 版本与加载器的文件，或调整配置的版本/加载器后重试。',
        details: { reasons: inspection.reasons, inspection },
      });
    }
    // 本地导入条目以 SHA1 作为主键：若资源库中该对象仅以其它哈希算法入库（如 sha256/sha512），补写一份 SHA1 对象
    if (!(await this.library.hasObject(inspection.sha1, bytes.length))) {
      await this.library.addBuffer(bytes, {
        kind,
        name: filename,
        source: meta.source ?? 'library',
        side: kind === 'mod' ? inspection.side ?? 'unknown' : undefined,
        modId: inspection.modId,
        version: inspection.version,
        format: inspection.format,
      });
    }
    await this.library.saveIndex();
    const requirement = this.buildLocalRequirement(kind, inspection, filename);
    const updated = await this.addRequirement(profileId, kind, requirement, options);
    return { profile: updated, inspection };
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
      ...(kind === 'mod' ? { side: modSideFromModrinth(hit) } : {}),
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
      // 不按 gameVersion 过滤 API 结果，列出全部文件供手动强制覆盖；用大版本匹配计算匹配标记
      const files = await cf.listFiles(mod.id, { modLoaderType: kind === 'mod' && loaderName ? cfLoaderType(loaderName) ?? undefined : undefined, pageSize: 50, signal: input.signal });
      const cfLoader = loaderName ? cfLoaderName(loaderName) : null;
      const versions: ProjectVersionOption[] = files
        .sort((a, b) => Date.parse(b.fileDate) - Date.parse(a.fileDate))
        .map((file: CfFile) => {
          const gameVersions = file.gameVersions ?? [];
          const matchLevel = gameVersionMatch(gameVersions, input.mcVersion);
          const loaderMatch = kind !== 'mod' || !cfLoader || gameVersions.some((v) => v.toLowerCase() === cfLoader.toLowerCase());
          return {
            versionId: String(file.id),
            versionNumber: file.displayName || file.fileName,
            versionType: file.releaseType === 1 ? 'release' : file.releaseType === 2 ? 'beta' : file.releaseType === 3 ? 'alpha' : 'unknown',
            gameVersions,
            loaders: cfLoader ? [cfLoader] : [],
            datePublished: file.fileDate,
            filename: file.fileName,
            matchesProfile: matchLevel !== 'none' && loaderMatch,
            matchLevel,
            loaderMatch,
          };
        });
      return {
        project: { source: 'curseforge', id: String(mod.id), slug: mod.slug, title: mod.name, projectType: kind },
        versions,
      };
    }
    const project = await this.modrinth.getProject(input.project, { signal: input.signal });
    const all = sortVersionsNewestFirst(await this.modrinth.listVersions(project.id, { signal: input.signal }));
    const versions: ProjectVersionOption[] = all.map((version) => {
      const match = versionProfileMatch(version, { mcVersion: input.mcVersion, loader: loaderName, projectKind: kind });
      return {
        versionId: version.id,
        versionNumber: version.version_number,
        versionType: version.version_type,
        gameVersions: version.game_versions,
        loaders: version.loaders,
        datePublished: version.date_published,
        filename: pickPrimaryFile(version)?.filename,
        matchesProfile: match.matches,
        matchLevel: match.game,
        loaderMatch: match.loader,
      };
    });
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

  async updateServerConfig(id: string, patch: ServerConfigPatch): Promise<ServerDetails> {
    if (this.serverRunner.isRunning(id)) {
      throw new LauncherError('服务端正在运行中，无法修改配置', {
        code: 'SERVER_RUNNING',
        suggestion: '请先停止服务端再保存配置（运行中的服务端退出时可能覆盖 server.properties，内存等启动参数也需重启后生效）。',
      });
    }
    return this.servers.updateServerConfig(id, patch);
  }

  async deleteServer(id: string, confirmation: { confirmed: boolean }): Promise<{ id: string }> {
    if (this.serverRunner.isRunning(id)) {
      throw new LauncherError('服务端正在运行中，无法删除', {
        code: 'SERVER_RUNNING',
        suggestion: '请先停止该服务端进程，再删除服务端实例。',
      });
    }
    return this.servers.deleteServer(id, confirmation);
  }

  startServer(id: string, options?: StartServerOptions): Promise<ServerProcessInfo> {
    return this.serverRunner.start(id, options);
  }

  stopServer(id: string, options?: StopServerOptions): Promise<ServerProcessInfo> {
    return this.serverRunner.stop(id, options);
  }

  getServerProcessStatus(id: string): ServerProcessInfo {
    return this.serverRunner.status(id);
  }

  listRunningServers(): ServerProcessInfo[] {
    return this.serverRunner.listRunning();
  }

  waitForServerExit(id: string): Promise<ServerProcessInfo> {
    return this.serverRunner.waitForExit(id);
  }

  sendServerCommand(id: string, command: string): boolean {
    return this.serverRunner.sendCommand(id, command);
  }

  async stopAllServers(options?: StopServerOptions): Promise<void> {
    await this.serverRunner.stopAll(options);
  }

  killServerProcesses(): void {
    this.serverRunner.killAll();
  }

  /**
   * 判定某个 Profile 模组的适用侧（用于导入服务端过滤与对话框展示）：
   * local.side → 锁文件 LockedModFile.side → 资源库索引元数据（本地 sha1 / 锁定文件 sha1）→
   * 读取资源库中本地文件元数据 → Modrinth 项目 client_side/server_side（带缓存）；离线或无法判断时为 unknown。
   */
  private async resolveRequirementSide(
    profile: Profile,
    req: Requirement,
    projectSideCache?: Map<string, ModSide>,
  ): Promise<ModSide> {
    if (req.local?.side) return req.local.side;
    const locked = profile.locked?.mods.find(
      (m) =>
        m.source === req.source &&
        ((req.projectId && m.projectId && req.projectId.toLowerCase() === m.projectId.toLowerCase()) ||
          m.project.toLowerCase() === req.project.toLowerCase()),
    );
    if (locked?.side) return locked.side;
    let index: Awaited<ReturnType<ResourceLibrary['loadIndex']>> | null = null;
    const loadIndexOnce = async () => {
      if (!index) index = await this.library.loadIndex();
      return index;
    };
    if (req.source === 'local' && req.local?.sha1) {
      const meta = (await loadIndexOnce()).objects[req.local.sha1.toLowerCase()];
      if (meta?.side) return meta.side;
      if (await this.library.hasObject(req.local.sha1).catch(() => false)) {
        try {
          const bytes = await this.library.readObjectBuffer(req.local.sha1);
          const inspected = inspectImportMetadata(bytes, req.local.filename, 'mod');
          if (inspected.recognized && inspected.side) return inspected.side;
        } catch {
          /* 忽略，继续尝试其它来源 */
        }
      }
    }
    if (locked?.sha1) {
      const meta = (await loadIndexOnce()).objects[locked.sha1.toLowerCase()];
      if (meta?.side) return meta.side;
    }
    if (req.source === 'modrinth') {
      const key = (req.projectId ?? req.project).toLowerCase();
      const cached = projectSideCache?.get(key);
      if (cached) return cached;
      try {
        const project = await this.modrinth.getProject(req.projectId ?? req.project);
        const side = modSideFromModrinth(project);
        projectSideCache?.set(key, side);
        if (side !== 'unknown') return side;
      } catch {
        /* 离线或接口失败：按未知处理 */
      }
    }
    return 'unknown';
  }

  /** 供“从配置导入服务端”对话框展示：返回 Profile 每个模组（按 mods 顺序）的适用侧 */
  async getProfileModSides(profileId: string): Promise<{ sides: ModSide[] }> {
    const profile = await this.profiles.get(profileId);
    const cache = new Map<string, ModSide>();
    const sides: ModSide[] = [];
    for (const req of profile.mods) {
      sides.push(await this.resolveRequirementSide(profile, req, cache));
    }
    return { sides };
  }

  private static modSelectorCandidates(req: Requirement): string[] {
    const title = req.title ?? req.project;
    return [
      req.project,
      req.projectId ?? '',
      `${req.source}:${req.project}`,
      `${req.source}:${req.projectId ?? req.project}`,
      title,
      req.local?.modId ?? '',
    ]
      .filter(Boolean)
      .map((v) => v.toLowerCase());
  }

  /**
   * 从游戏配置导入服务端：保留 Minecraft 版本与加载器/加载器版本，默认过滤仅客户端模组与资源包；
   * 支持 forceKeep / keepMods 强制保留仅客户端模组，excludeMods 排除任意模组（启动时若不匹配由服务端/加载器报错）。
   */
  async importProfileToServer(input: ImportProfileToServerInput, hooks?: JobHooks): Promise<ImportProfileToServerResult> {
    const profile = await this.profiles.get(input.profileId);
    const serverName = (input.name ?? '').trim() || `${profile.name} 服务端`;
    const toSet = (values?: string[]) => new Set((values ?? []).map((v) => v.trim().toLowerCase()).filter(Boolean));
    const forceSet = toSet(input.forceKeep);
    const keepSet = toSet(input.keepMods);
    const excludeSet = toSet(input.excludeMods);
    const sideCache = new Map<string, ModSide>();
    const type: ServerType = profile.loader.type;
    const loaderVersion = profile.locked?.loader.version ?? profile.loader.version;
    const server = await this.createServer(
      {
        name: serverName,
        type,
        minecraft: profile.minecraft,
        ...(profile.loader.type !== 'vanilla' && loaderVersion ? { build: loaderVersion } : {}),
      },
      hooks,
    );
    const importedMods: string[] = [];
    const forcedKeptMods: string[] = [];
    const skippedClientMods: { title: string; project: string; projectId?: string }[] = [];
    const excludedMods: { title: string; project: string; projectId?: string }[] = [];
    const failedMods: { title: string; message: string; suggestion?: string }[] = [];
    for (const req of profile.mods) {
      const title = req.title ?? req.project;
      const side = await this.resolveRequirementSide(profile, req, sideCache);
      const candidates = LauncherContext.modSelectorCandidates(req);
      const matches = (set: Set<string>) => candidates.some((c) => set.has(c));
      const keepRequested = matches(keepSet) || matches(forceSet);
      const excludeRequested = matches(excludeSet) && !keepRequested;
      if (side === 'client') {
        if (!keepRequested) {
          skippedClientMods.push({ title, project: req.project, ...(req.projectId ? { projectId: req.projectId } : {}) });
          continue;
        }
      } else if (excludeRequested) {
        excludedMods.push({ title, project: req.project, ...(req.projectId ? { projectId: req.projectId } : {}) });
        continue;
      }
      const reqCopy: Partial<Requirement> = {
        source: req.source,
        project: req.project,
        projectId: req.projectId,
        title: req.title,
        mode: req.mode,
        channel: req.channel,
        pinnedVersionId: req.pinnedVersionId,
        pinnedVersionNumber: req.pinnedVersionNumber,
        ...(req.local ? { local: { ...req.local } } : {}),
      };
      if (side === 'client' && keepRequested) {
        forcedKeptMods.push(title);
        if (reqCopy.local) {
          reqCopy.local.allowIncompatible = true;
          reqCopy.local.reasons = [...(reqCopy.local.reasons ?? []), '仅客户端模组（导入服务端时由用户强制保留）'];
        }
      }
      try {
        await this.addServerMod(server.id, reqCopy, hooks);
        importedMods.push(title);
      } catch (error) {
        const friendly = toUserFacingError(error);
        failedMods.push({ title, message: friendly.message, ...(friendly.suggestion ? { suggestion: friendly.suggestion } : {}) });
      }
    }
    hooks?.onProgress?.({
      jobId: hooks?.jobId,
      phase: 'done',
      label: `已从配置「${profile.name}」导入服务端「${serverName}」：保留 ${importedMods.length} 个模组，过滤仅客户端模组 ${skippedClientMods.length} 个${excludedMods.length ? `、手动排除 ${excludedMods.length} 个` : ''}、资源包 ${profile.resourcepacks.length} 个${forcedKeptMods.length ? `，强制保留 ${forcedKeptMods.length} 个` : ''}${failedMods.length ? `，失败 ${failedMods.length} 个` : ''}`,
      done: 1,
      total: 1,
    });
    return {
      server: await this.getServer(server.id),
      importedMods,
      forcedKeptMods,
      skippedClientMods,
      excludedMods,
      skippedResourcepacks: profile.resourcepacks.length,
      failedMods,
    };
  }

  addServerMod(id: string, input: Partial<Requirement>, hooks?: ServerHooks): Promise<ServerDetails> {
    return this.servers.addServerMod(id, input, hooks);
  }

  removeServerMod(id: string, index: number, hooks?: ServerHooks): Promise<ServerDetails> {
    return this.servers.removeServerMod(id, index, hooks);
  }

  inspectServerMod(id: string, filePath: string): Promise<ImportInspection> {
    return this.servers.inspectServerMod(id, filePath);
  }

  importServerMod(id: string, filePath: string, options?: { force?: boolean } & ServerHooks): Promise<{ server: ServerDetails; inspection: ImportInspection }> {
    return this.servers.importServerMod(id, filePath, options);
  }

  installServerMods(id: string, hooks?: ServerHooks): Promise<ServerDetails> {
    return this.servers.installServerMods(id, hooks);
  }

  inspectServerLibraryMod(id: string, hash: string): Promise<ImportInspection> {
    return this.servers.inspectServerLibraryMod(id, hash);
  }

  importServerLibraryMod(id: string, hash: string, options?: { force?: boolean } & ServerHooks): Promise<{ server: ServerDetails; inspection: ImportInspection }> {
    return this.servers.importServerLibraryMod(id, hash, options);
  }

  /** 列出某个加载器可用于指定 Minecraft 版本的版本（默认版本为推荐/最新稳定） */
  async listLoaderVersions(
    loaderType: 'fabric' | 'forge' | 'neoforge',
    minecraft: string,
  ): Promise<{ versions: string[]; defaultVersion?: string }> {
    if (loaderType === 'fabric') {
      const { loaders } = await this.fabric.listLoaders(minecraft);
      const versions = loaders.map((l) => l.version);
      const stable = loaders.find((l) => l.stable) ?? loaders[0];
      return { versions, defaultVersion: stable?.version };
    }
    if (loaderType === 'forge') {
      const versions = await this.forge.listVersions(minecraft);
      let defaultVersion: string | undefined;
      try {
        defaultVersion = await this.forge.defaultVersion(minecraft);
      } catch {
        defaultVersion = versions[0];
      }
      return { versions, defaultVersion };
    }
    const versions = await this.neoforge.versionsForMc(minecraft);
    let defaultVersion: string | undefined;
    try {
      defaultVersion = await this.neoforge.defaultVersion(minecraft);
    } catch {
      defaultVersion = versions[0];
    }
    return { versions, defaultVersion };
  }

  // ---------------------------------------------------------------------------
  // 世界（资源库只记录路径引用；导入时由目标配置/服务端发起复制）
  // ---------------------------------------------------------------------------

  private async resolveWorldView(record: WorldRecord): Promise<WorldView> {
    let resolvedPath: string | null = null;
    let sourceAvailable = false;
    let label = record.sourceKind === 'profile' ? `配置 ${record.sourceId}` : `服务端 ${record.sourceId}`;
    if (record.sourceKind === 'profile') {
      try {
        const profile = await this.profiles.get(record.sourceId);
        resolvedPath = path.join(this.installer.layout(profile).root, ...record.relativePath.split('/'));
        sourceAvailable = true;
        label = `配置「${profile.name}」`;
      } catch {
        resolvedPath = null;
        sourceAvailable = false;
      }
    } else {
      try {
        const server = await this.servers.get(record.sourceId);
        resolvedPath = path.join(server.dir, ...record.relativePath.split('/'));
        sourceAvailable = true;
        label = `服务端「${server.name}」`;
      } catch {
        resolvedPath = null;
        sourceAvailable = false;
      }
    }
    const available = resolvedPath ? await worldDirHasLevelDat(resolvedPath) : false;
    const sourceRunning = record.sourceKind === 'profile' ? this.gameLauncher.isRunning(record.sourceId) : this.serverRunner.isRunning(record.sourceId);
    const autoSeed = record.seed !== undefined ? record.seed : available && resolvedPath ? (await readLevelDatInfo(resolvedPath)).seed : null;
    const seed = record.manualSeed !== undefined ? record.manualSeed : autoSeed;
    return { ...record, resolvedPath, sourceAvailable, available, sourceLabel: label, sourceRunning, seed };
  }

  private async findWorldRecord(ref: string): Promise<WorldRecord> {
    const index = await this.worldStore.load();
    const lower = ref.trim().toLowerCase();
    const exact = index.worlds.find((w) => w.id.toLowerCase() === lower);
    if (exact) return exact;
    const matches = index.worlds.filter((w) => w.id.toLowerCase().startsWith(lower));
    if (matches.length === 1) return matches[0]!;
    if (matches.length === 0) {
      throw new LauncherError(`资源库中没有找到世界记录：${ref}`, {
        code: 'WORLD_NOT_FOUND',
        suggestion: '请先运行“扫描世界”（lumen world scan）以记录配置与服务端中的世界。',
      });
    }
    throw new LauncherError(`世界 ID 前缀「${ref}」匹配到多个世界，请输入更长的前缀或完整 ID`, {
      code: 'WORLD_AMBIGUOUS',
      suggestion: '使用 lumen world list 查看完整的世界 ID。',
    });
  }

  /** 扫描所有 Profile 实例与已安装服务端的世界目录（saves/<world>、<level-name>），只记录路径，不复制/不哈希世界文件 */
  async scanWorlds(): Promise<WorldScanResult> {
    const records: WorldRecord[] = [];
    const scannedAt = new Date().toISOString();
    const { profiles } = await this.profiles.listWithErrors();
    for (const profile of profiles) {
      const root = this.installer.layout(profile).root;
      const savesDir = path.join(root, 'saves');
      const entries = await fsp.readdir(savesDir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const full = path.join(savesDir, entry.name);
        if (!(await worldDirHasLevelDat(full))) continue;
        const relativePath = `saves/${entry.name}`;
        const levelInfo = await readLevelDatInfo(full);
        records.push({
          formatVersion: 1,
          id: worldRecordId('profile', profile.id, relativePath),
          name: entry.name,
          sourceKind: 'profile',
          sourceId: profile.id,
          sourceName: profile.name,
          relativePath,
          folderName: entry.name,
          mcVersion: profile.minecraft,
          loaderType: profile.loader.type,
          seed: levelInfo.seed,
          scannedAt,
          lastPath: full,
        });
      }
    }
    const servers = await this.servers.list();
    for (const server of servers) {
      const levelName = sanitizeWorldFolderName(server.levelName || 'world');
      const full = path.join(server.dir, levelName);
      if (!(await worldDirHasLevelDat(full))) continue;
      const levelInfo = await readLevelDatInfo(full);
      records.push({
        formatVersion: 1,
        id: worldRecordId('server', server.id, levelName),
        name: levelName,
        sourceKind: 'server',
        sourceId: server.id,
        sourceName: server.name,
        relativePath: levelName,
        folderName: levelName,
        mcVersion: server.minecraft,
        loaderType: server.type,
        seed: levelInfo.seed,
        scannedAt,
        lastPath: full,
      });
    }
    const { added, updated } = await this.worldStore.upsert(records);
    return { scanned: records.length, added, updated, worlds: await this.listWorlds() };
  }

  /** 列出资源库中记录的世界（含来源解析路径与可用状态） */
  async listWorlds(): Promise<WorldView[]> {
    const index = await this.worldStore.load();
    const views: WorldView[] = [];
    for (const record of index.worlds) {
      views.push(await this.resolveWorldView(record));
    }
    views.sort((a, b) => a.name.localeCompare(b.name) || a.sourceLabel.localeCompare(b.sourceLabel));
    return views;
  }

  /** 只移除世界记录（不删除任何世界文件） */
  async removeWorld(id: string): Promise<{ removed: WorldRecord }> {
    const record = await this.findWorldRecord(id);
    const removed = await this.worldStore.remove(record.id);
    if (!removed) {
      throw new LauncherError(`资源库中没有找到世界记录：${id}`, { code: 'WORLD_NOT_FOUND', suggestion: '请刷新世界列表。' });
    }
    return { removed };
  }

  /** 手动设置世界种子（level.dat 未包含种子/解析失败时使用）；传 null 或空字符串清除手动种子，恢复自动读取 */
  async setWorldManualSeed(worldId: string, seed: string | null): Promise<WorldView> {
    const record = await this.findWorldRecord(worldId);
    const normalized = seed === null || seed.trim() === '' ? null : normalizeManualSeed(seed);
    const updated = await this.worldStore.setManualSeed(record.id, normalized);
    if (!updated) {
      throw new LauncherError(`资源库中没有找到世界记录：${worldId}`, { code: 'WORLD_NOT_FOUND', suggestion: '请刷新世界列表。' });
    }
    return this.resolveWorldView(updated);
  }

  private assertWorldSourceIdle(record: WorldRecord): void {
    if (record.sourceKind === 'server') {
      if (this.serverRunner.isRunning(record.sourceId)) {
        throw new LauncherError('来源服务端正在运行中，无法复制其世界', {
          code: 'SERVER_RUNNING',
          suggestion: '请先停止来源服务端，再导入世界（避免复制到写入中的不完整世界）。',
        });
      }
    } else if (this.gameLauncher.isRunning(record.sourceId)) {
      throw new LauncherError('来源配置的游戏正在运行中，无法复制其世界', {
        code: 'GAME_RUNNING',
        suggestion: '请先关闭正在运行的游戏，再导入世界。',
      });
    }
  }

  private async copyWorldFolder(
    src: string,
    worldName: string,
    dest: string,
    targetLabel: string,
    options: WorldImportOptions | undefined,
    verb = '复制世界',
  ): Promise<{ targetPath: string; files: number; bytes: number; links: number }> {
    const norm = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
    if (norm(src) === norm(dest)) {
      throw new LauncherError('来源世界与目标位置相同，无需导入', {
        code: 'WORLD_SAME_LOCATION',
        suggestion: '请选择另一个目标配置/服务端，或修改目标世界名称。',
      });
    }
    let exists = false;
    try {
      await fsp.stat(dest);
      exists = true;
    } catch {
      exists = false;
    }
    if (exists) {
      if (!options?.overwrite) {
        throw new LauncherError(`目标世界已存在：${dest}`, {
          code: 'WORLD_TARGET_EXISTS',
          suggestion: '可改用其它世界名称，或显式启用“覆盖目标世界”（overwrite；会先删除目标世界文件夹，不可撤销）。',
        });
      }
      await fsp.rm(dest, { recursive: true, force: true });
    }
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    options?.onProgress?.({
      jobId: options.jobId,
      phase: 'world',
      label: `正在${verb}「${worldName}」→ ${targetLabel}…`,
      bytesDone: 0,
    });
    const copied = await copyDirectory(src, dest, {
      signal: options?.signal,
      onProgress: (p) => {
        options?.onProgress?.({
          jobId: options.jobId,
          phase: 'world',
          label: `${verb}「${worldName}」→ ${targetLabel}（已复制 ${p.files} 个文件，${(p.bytes / 1048576).toFixed(1)} MB）`,
          bytesDone: p.bytes,
        });
      },
    });
    options?.onProgress?.({
      jobId: options.jobId,
      phase: 'done',
      label: `世界「${worldName}」已${verb}到 ${targetLabel}：${dest}（${copied.files} 个文件，${(copied.bytes / 1048576).toFixed(1)} MB）`,
      done: 1,
      total: 1,
      bytesDone: copied.bytes,
    });
    return { targetPath: dest, files: copied.files, bytes: copied.bytes, links: copied.links };
  }

  private async copyWorldFromRecord(
    record: WorldRecord,
    view: WorldView,
    dest: string,
    targetLabel: string,
    options?: WorldImportOptions,
  ): Promise<WorldImportResult> {
    const src = view.resolvedPath!;
    const copied = await this.copyWorldFolder(src, record.name, dest, targetLabel, options, '复制世界');
    return { worldId: record.id, worldName: record.name, sourcePath: src, ...copied };
  }

  /** 从资源库世界记录导入/复制到指定 Profile 的 saves/<name>（资源库本身不保存世界文件） */
  async importWorldToProfile(worldId: string, profileId: string, options?: WorldImportOptions): Promise<WorldImportResult> {
    const record = await this.findWorldRecord(worldId);
    const view = await this.resolveWorldView(record);
    if (!view.available || !view.resolvedPath) {
      throw new LauncherError(`世界「${record.name}」的来源不可用或缺少 level.dat`, {
        code: 'WORLD_SOURCE_MISSING',
        suggestion: `请确认${view.sourceLabel}的世界目录仍然存在且包含 level.dat，然后重新运行“扫描世界”。`,
      });
    }
    this.assertWorldSourceIdle(record);
    const profile = await this.profiles.get(profileId);
    if (this.gameLauncher.isRunning(profileId)) {
      throw new LauncherError('目标配置的游戏正在运行中，无法导入世界', {
        code: 'GAME_RUNNING',
        suggestion: '请先关闭正在运行的游戏，再导入世界。',
      });
    }
    const folderName = sanitizeWorldFolderName(options?.targetName?.trim() || record.name || record.folderName);
    const savesDir = path.join(this.installer.layout(profile).root, 'saves');
    const dest = path.join(savesDir, folderName);
    return this.copyWorldFromRecord(record, view, dest, `配置「${profile.name}」`, options);
  }

  /** 从资源库世界记录导入/复制到服务端的世界目录（level-name） */
  async importWorldToServer(worldId: string, serverId: string, options?: WorldImportOptions): Promise<WorldImportResult> {
    const record = await this.findWorldRecord(worldId);
    const view = await this.resolveWorldView(record);
    if (!view.available || !view.resolvedPath) {
      throw new LauncherError(`世界「${record.name}」的来源不可用或缺少 level.dat`, {
        code: 'WORLD_SOURCE_MISSING',
        suggestion: `请确认${view.sourceLabel}的世界目录仍然存在且包含 level.dat，然后重新运行“扫描世界”。`,
      });
    }
    this.assertWorldSourceIdle(record);
    const server = await this.servers.get(serverId);
    if (this.serverRunner.isRunning(serverId)) {
      throw new LauncherError('目标服务端正在运行中，无法导入世界', {
        code: 'SERVER_RUNNING',
        suggestion: '请先停止该服务端，再导入世界（避免覆盖正在写入的世界存档）。',
      });
    }
    const levelFolder = sanitizeWorldFolderName(server.levelName || 'world');
    const dest = path.join(server.dir, levelFolder);
    return this.copyWorldFromRecord(record, view, dest, `服务端「${server.name}」`, options);
  }

  // ---------------------------------------------------------------------------
  // 世界备份（实际副本保存在资源库 world-backups/<id>/world；标注种子、体积等）
  // ---------------------------------------------------------------------------

  private async resolveWorldBackupView(record: WorldBackupRecord): Promise<WorldBackupView> {
    const backupPath = this.worldBackupStore.backupWorldDir(record.id);
    const available = await worldDirHasLevelDat(backupPath);
    return { ...record, backupPath, available };
  }

  private async findWorldBackup(ref: string): Promise<WorldBackupRecord> {
    const index = await this.worldBackupStore.load();
    const lower = ref.trim().toLowerCase();
    const exact = index.backups.find((b) => b.id.toLowerCase() === lower);
    if (exact) return exact;
    const matches = index.backups.filter((b) => b.id.toLowerCase().startsWith(lower));
    if (matches.length === 1) return matches[0]!;
    if (matches.length === 0) {
      throw new LauncherError(`资源库中没有找到世界备份：${ref}`, {
        code: 'WORLD_BACKUP_NOT_FOUND',
        suggestion: '请刷新世界备份列表（lumen world backups）后重试。',
      });
    }
    throw new LauncherError(`世界备份 ID 前缀「${ref}」匹配到多个备份，请输入更长的前缀或完整 ID`, {
      code: 'WORLD_BACKUP_AMBIGUOUS',
      suggestion: '使用 lumen world backups 查看完整的备份 ID。',
    });
  }

  /** 列出资源库中的世界备份（含备份路径、可用性、种子、体积、文件数等） */
  async listWorldBackups(): Promise<WorldBackupView[]> {
    const index = await this.worldBackupStore.load();
    const views: WorldBackupView[] = [];
    for (const record of index.backups) views.push(await this.resolveWorldBackupView(record));
    views.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return views;
  }

  /**
   * 备份世界到资源库（复制整个世界文件夹到 <libraryRoot>/world-backups/<id>/world）。
   * 若来源配置/服务端正在运行，默认拒绝并提示风险；用户确认风险后可用 allowRunning=true 强制备份。
   * 备份记录标注种子（读取 level.dat）、体积、文件数、创建时间、来源与是否强制备份运行中的世界。
   */
  async createWorldBackup(worldId: string, options?: WorldBackupOptions): Promise<WorldBackupView> {
    let record = await this.findWorldRecord(worldId);
    if (options?.manualSeed !== undefined && options.manualSeed.trim() !== '') {
      const normalized = normalizeManualSeed(options.manualSeed);
      const updated = await this.worldStore.setManualSeed(record.id, normalized);
      if (updated) record = updated;
    }
    const view = await this.resolveWorldView(record);
    if (!view.available || !view.resolvedPath) {
      throw new LauncherError(`世界「${record.name}」的来源不可用或缺少 level.dat`, {
        code: 'WORLD_SOURCE_MISSING',
        suggestion: `请确认${view.sourceLabel}的世界目录仍然存在且包含 level.dat，然后重新运行“扫描世界”。`,
      });
    }
    const running = view.sourceRunning;
    if (running && !options?.allowRunning) {
      throw new LauncherError(`来源${view.sourceLabel}正在运行中，无法安全备份世界「${record.name}」`, {
        code: 'WORLD_SOURCE_RUNNING',
        suggestion:
          '运行中的世界可能仍在写入，备份可能不完整或损坏。建议先关闭来源配置的游戏或服务端再备份；如确实要强制备份，请确认风险后重试（界面中勾选风险确认 / CLI 加 --force-running）。',
      });
    }
    let id = generateWorldBackupId();
    for (let i = 0; i < 5; i += 1) {
      const exists = await fsp
        .access(this.worldBackupStore.backupDir(id))
        .then(() => true)
        .catch(() => false);
      if (!exists) break;
      id = generateWorldBackupId();
    }
    const backupWorldDir = this.worldBackupStore.backupWorldDir(id);
    await fsp.mkdir(path.dirname(backupWorldDir), { recursive: true });
    options?.onProgress?.({
      jobId: options.jobId,
      phase: 'world',
      label: `正在备份世界「${record.name}」到资源库${running ? '（来源正在运行，强制备份）' : ''}…`,
      bytesDone: 0,
    });
    let copied: { files: number; bytes: number; links: number };
    try {
      copied = await copyDirectory(view.resolvedPath, backupWorldDir, {
        signal: options?.signal,
        onProgress: (p) => {
          options?.onProgress?.({
            jobId: options.jobId,
            phase: 'world',
            label: `备份世界「${record.name}」到资源库（已复制 ${p.files} 个文件，${(p.bytes / 1048576).toFixed(1)} MB）`,
            bytesDone: p.bytes,
          });
        },
      });
    } catch (error) {
      await fsp.rm(this.worldBackupStore.backupDir(id), { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    const levelInfo = await readLevelDatInfo(backupWorldDir);
    const createdAt = new Date().toISOString();
    const manualSeed = record.manualSeed;
    const backup: WorldBackupRecord = {
      formatVersion: 1,
      id,
      name: record.name,
      sourceKind: record.sourceKind,
      sourceId: record.sourceId,
      ...(record.sourceName ? { sourceName: record.sourceName } : {}),
      worldId: record.id,
      sourcePath: view.resolvedPath,
      backupSubPath: 'world',
      createdAt,
      seed: manualSeed ?? levelInfo.seed,
      ...(manualSeed !== undefined ? { seedManual: true } : {}),
      sizeBytes: copied.bytes,
      files: copied.files,
      ...(record.mcVersion ? { mcVersion: record.mcVersion } : {}),
      ...(record.loaderType ? { loaderType: record.loaderType } : {}),
      ...(running ? { forcedWhileRunning: true } : {}),
    };
    await this.worldBackupStore.add(backup);
    options?.onProgress?.({
      jobId: options.jobId,
      phase: 'done',
      label: `已备份世界「${record.name}」到资源库：${id}（${(copied.bytes / 1048576).toFixed(1)} MB，${copied.files} 个文件，种子 ${manualSeed ?? levelInfo.seed ?? '未知'}${manualSeed !== undefined ? '（手动）' : ''}${running ? '，强制备份运行中的世界' : ''}）`,
      done: 1,
      total: 1,
      bytesDone: copied.bytes,
    });
    return { ...backup, backupPath: backupWorldDir, available: true };
  }

  /** 删除一个世界备份（只删除资源库中的备份副本与记录，不影响原始世界） */
  async deleteWorldBackup(ref: string): Promise<{ removed: WorldBackupRecord }> {
    const record = await this.findWorldBackup(ref);
    await fsp.rm(this.worldBackupStore.backupDir(record.id), { recursive: true, force: true });
    const removed = await this.worldBackupStore.remove(record.id);
    return { removed: removed ?? record };
  }

  /** 把世界备份恢复/复制到指定 Profile 的 saves/<name> */
  async restoreWorldBackupToProfile(backupId: string, profileId: string, options?: WorldImportOptions): Promise<WorldImportResult> {
    const backup = await this.findWorldBackup(backupId);
    const view = await this.resolveWorldBackupView(backup);
    if (!view.available) {
      throw new LauncherError(`世界备份「${backup.name}」的文件缺失或损坏`, {
        code: 'WORLD_BACKUP_MISSING',
        suggestion: '资源库中的备份目录可能已被手动删除；请选择其它备份或重新备份世界。',
      });
    }
    const profile = await this.profiles.get(profileId);
    if (this.gameLauncher.isRunning(profileId)) {
      throw new LauncherError('目标配置的游戏正在运行中，无法恢复世界备份', {
        code: 'GAME_RUNNING',
        suggestion: '请先关闭正在运行的游戏，再恢复世界备份。',
      });
    }
    const folderName = sanitizeWorldFolderName(options?.targetName?.trim() || backup.name || 'world');
    const savesDir = path.join(this.installer.layout(profile).root, 'saves');
    const dest = path.join(savesDir, folderName);
    const copied = await this.copyWorldFolder(view.backupPath, backup.name, dest, `配置「${profile.name}」（恢复备份 ${backup.id}）`, options, '恢复备份');
    return { worldId: backup.id, worldName: backup.name, sourcePath: view.backupPath, ...copied };
  }

  /** 把世界备份恢复/复制到服务端主世界目录（level-name） */
  async restoreWorldBackupToServer(backupId: string, serverId: string, options?: WorldImportOptions): Promise<WorldImportResult> {
    const backup = await this.findWorldBackup(backupId);
    const view = await this.resolveWorldBackupView(backup);
    if (!view.available) {
      throw new LauncherError(`世界备份「${backup.name}」的文件缺失或损坏`, {
        code: 'WORLD_BACKUP_MISSING',
        suggestion: '资源库中的备份目录可能已被手动删除；请选择其它备份或重新备份世界。',
      });
    }
    const server = await this.servers.get(serverId);
    if (this.serverRunner.isRunning(serverId)) {
      throw new LauncherError('目标服务端正在运行中，无法恢复世界备份', {
        code: 'SERVER_RUNNING',
        suggestion: '请先停止该服务端，再恢复世界备份（避免覆盖正在写入的世界存档）。',
      });
    }
    const levelFolder = sanitizeWorldFolderName(server.levelName || 'world');
    const dest = path.join(server.dir, levelFolder);
    const copied = await this.copyWorldFolder(view.backupPath, backup.name, dest, `服务端「${server.name}」（恢复备份 ${backup.id}）`, options, '恢复备份');
    return { worldId: backup.id, worldName: backup.name, sourcePath: view.backupPath, ...copied };
  }

  /** 把内部错误转为 UI 友好的结构 */
  static toUserFacing(error: unknown): UserFacingError {
    return toUserFacingError(error);
  }
}

export { lockMatchesProfile };
