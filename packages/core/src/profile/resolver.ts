import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  cfFileHashes,
  cfLoaderName,
  cfLoaderType,
  type CfFile,
  type CfMod,
  type CurseForgeClient,
} from '../curseforge/client';
import { errorMessage, LauncherError } from '../errors';
import { resolveLibraries, type ResolvedLibraryFile } from '../mojang/libraries';
import { mergeLoaderProfile } from '../mojang/effectiveVersion';
import type { MojangService } from '../mojang/mojangService';
import { createRuleEnvironment } from '../mojang/rules';
import { mavenKey, parseMavenName, type VersionJson } from '../mojang/versionJson';
import type { FabricService } from '../loaders/fabric';
import type { ForgeService } from '../loaders/forge';
import type { LoaderInstallerService } from '../loaders/installer';
import type { NeoForgeService } from '../loaders/neoforge';
import { primaryHash, type ResourceLibrary } from '../library/resourceLibrary';
import { silentLogger, type Logger } from '../logger';
import type { ModrinthClient, ModrinthProject, ModrinthVersion } from '../modrinth/client';
import {
  channelRank,
  filterVersionsForProfile,
  gameVersionMatch,
  pickPrimaryFile,
  selectVersionForProfile,
  stabilityRank,
  type ProjectKind,
  type StabilityChannel,
} from '../modrinth/select';
import { hashBuffer, normalizeHash } from '../net/downloader';
import type { PlatformInfo } from '../platform';
import {
  loaderDisplayName,
  modSideFromModrinth,
  type LockedLibrary,
  type LockedModFile,
  type Profile,
  type ProfileLock,
  type Requirement,
} from './schema';

export interface ResolveProgress {
  phase: string;
  label: string;
  done?: number;
  total?: number;
  bytesDone?: number;
  bytesTotal?: number;
}

export interface ResolveOptions {
  signal?: AbortSignal;
  onProgress?: (progress: ResolveProgress) => void;
}

export interface ProfileResolverOptions {
  mojang: MojangService;
  fabric: FabricService;
  forge: ForgeService;
  neoforge: NeoForgeService;
  getLoaderInstaller: () => LoaderInstallerService;
  modrinth: ModrinthClient;
  getCurseForge: () => CurseForgeClient;
  library: ResourceLibrary;
  platform: PlatformInfo;
  logger?: Logger;
}

interface ResolvedRequirement {
  lock: LockedModFile;
  modrinthVersion?: ModrinthVersion;
  cfFile?: CfFile;
}

interface QueueItem {
  req: Requirement;
  dependencyOf?: string;
}

function sha1Hex(text: string): string {
  return crypto.createHash('sha1').update(text, 'utf8').digest('hex');
}

function toLockedLibrary(file: ResolvedLibraryFile): LockedLibrary {
  const locked: LockedLibrary = {
    name: file.name,
    path: file.path,
    url: file.url,
    source: file.source,
  };
  if (file.sha1) locked.sha1 = file.sha1;
  if (file.sha256) locked.sha256 = file.sha256;
  if (file.sha512) locked.sha512 = file.sha512;
  if (file.md5) locked.md5 = file.md5;
  if (file.size !== undefined) locked.size = file.size;
  if (file.isNativeExtract) locked.isNativeExtract = true;
  if (file.extractExclude && file.extractExclude.length > 0) locked.extractExclude = file.extractExclude;
  if (file.localArtifact) locked.localArtifact = true;
  return locked;
}

function libraryKey(name: string): string {
  const maven = parseMavenName(name);
  return maven ? mavenKey(maven) : name;
}

function cfStabilityRank(releaseType: number): number {
  switch (releaseType) {
    case 1:
      return 3;
    case 2:
      return 2;
    case 3:
      return 1;
    default:
      return 0;
  }
}

function cfReleaseTypeName(releaseType: number): LockedModFile['versionType'] {
  switch (releaseType) {
    case 1:
      return 'release';
    case 2:
      return 'beta';
    case 3:
      return 'alpha';
    default:
      return 'unknown';
  }
}

function cfFileMatches(file: CfFile, mcVersion: string, loaderName: string | null, kind: ProjectKind): boolean {
  const versions = file.gameVersions ?? [];
  if (gameVersionMatch(versions, mcVersion) === 'none') return false;
  if (kind === 'mod' && loaderName) {
    return versions.some((v) => v.toLowerCase() === loaderName.toLowerCase());
  }
  return true;
}

/**
 * Profile 解析器：把「配置 + 模组名/手动固定项」解析为确定的锁文件内容：
 * MC 版本 JSON、加载器版本与 profile、实际生效的库列表、资源索引、以及模组/资源包选中的具体版本与哈希。
 */
export class ProfileResolver {
  private readonly mojang: MojangService;
  private readonly fabric: FabricService;
  private readonly forge: ForgeService;
  private readonly neoforge: NeoForgeService;
  private readonly getLoaderInstaller: () => LoaderInstallerService;
  private readonly modrinth: ModrinthClient;
  private readonly getCurseForge: () => CurseForgeClient;
  private readonly library: ResourceLibrary;
  private readonly platform: PlatformInfo;
  private readonly logger: Logger;

  constructor(options: ProfileResolverOptions) {
    this.mojang = options.mojang;
    this.fabric = options.fabric;
    this.forge = options.forge;
    this.neoforge = options.neoforge;
    this.getLoaderInstaller = options.getLoaderInstaller;
    this.modrinth = options.modrinth;
    this.getCurseForge = options.getCurseForge;
    this.library = options.library;
    this.platform = options.platform;
    this.logger = options.logger ?? silentLogger;
  }

  async resolve(profile: Profile, options?: ResolveOptions): Promise<ProfileLock> {
    const signal = options?.signal;
    const mc = profile.minecraft;
    const hooks = {
      signal,
      onProgress: options?.onProgress
        ? (progress: { phase?: string; label: string; done?: number; total?: number; bytesDone?: number; bytesTotal?: number }) =>
            options.onProgress?.({
              phase: progress.phase ?? 'loader',
              label: progress.label,
              done: progress.done,
              total: progress.total,
              bytesDone: progress.bytesDone,
              bytesTotal: progress.bytesTotal,
            })
        : undefined,
    };

    // 1. 原版版本 JSON
    const { json: vanillaJson, entry: versionEntry } = await this.mojang.getVersionJson(mc, { signal });
    if (!vanillaJson.downloads?.client?.url || !vanillaJson.downloads.client.sha1) {
      throw new LauncherError(`Minecraft ${mc} 的版本 JSON 缺少客户端下载信息`, {
        code: 'VERSION_UNSUPPORTED',
        suggestion: '该版本可能过于古老或不是标准客户端版本，请更换其它版本。',
      });
    }
    const clientInfo = vanillaJson.downloads.client;

    // 2. 加载器
    let loaderProfile: VersionJson | null = null;
    let loaderProfileRaw: string | null = null;
    let loaderVersion: string | undefined;
    /** Forge / NeoForge 安装器输出目录（用于把本地生成的库入库） */
    let loaderInstallDir: string | null = null;
    switch (profile.loader.type) {
      case 'vanilla':
        break;
      case 'fabric': {
        loaderVersion = profile.loader.version?.trim() || (await this.fabric.latestStableLoader(mc));
        await this.fabric.assertCompatible(mc, loaderVersion, { signal });
        const result = await this.fabric.getProfileJson(mc, loaderVersion, { signal });
        loaderProfile = result.json;
        loaderProfileRaw = result.raw;
        break;
      }
      case 'forge': {
        loaderVersion = profile.loader.version?.trim() || (await this.forge.defaultVersion(mc));
        await this.forge.assertCompatible(mc, loaderVersion);
        const installed = await this.getLoaderInstaller().ensureForgeClient(mc, loaderVersion, hooks);
        loaderProfile = installed.versionJson;
        loaderProfileRaw = installed.canonicalRaw;
        loaderInstallDir = installed.installDir;
        break;
      }
      case 'neoforge': {
        loaderVersion = profile.loader.version?.trim() || (await this.neoforge.defaultVersion(mc));
        await this.neoforge.assertCompatible(mc, loaderVersion);
        const installed = await this.getLoaderInstaller().ensureNeoForgeClient(mc, loaderVersion, hooks);
        loaderProfile = installed.versionJson;
        loaderProfileRaw = installed.canonicalRaw;
        loaderInstallDir = installed.installDir;
        break;
      }
      default:
        throw new LauncherError(`未知的加载器类型：${String(profile.loader.type)}`, {
          code: 'LOADER_UNKNOWN',
          suggestion: '请选择原版、Fabric、Forge 或 NeoForge。',
        });
    }

    // 3. 合并版本 JSON 并解析库
    const effectiveJson = mergeLoaderProfile(vanillaJson, loaderProfile);
    const env = createRuleEnvironment(this.platform, {});
    const vanillaRes = resolveLibraries(vanillaJson.libraries ?? [], env, this.platform, 'minecraft', this.logger);
    const loaderRes = loaderProfile
      ? resolveLibraries(loaderProfile.libraries ?? [], env, this.platform, 'loader', this.logger)
      : { classpath: [] as ResolvedLibraryFile[], natives: [] as ResolvedLibraryFile[], warnings: [] as string[] };
    const classpathMap = new Map<string, ResolvedLibraryFile>();
    for (const lib of vanillaRes.classpath) classpathMap.set(libraryKey(lib.name), lib);
    for (const lib of loaderRes.classpath) classpathMap.set(libraryKey(lib.name), lib);
    const libraries = [...classpathMap.values()];
    const natives = [...vanillaRes.natives, ...loaderRes.natives];
    for (const warning of [...vanillaRes.warnings, ...loaderRes.warnings]) {
      this.logger.warn(`[resolve] ${warning}`);
    }
    if (loaderInstallDir) {
      // Forge / NeoForge：安装器已把依赖库（含本地生成的 client/server 分类器 jar）写入安装目录的 libraries/，
      // 这里逐一校验哈希（如有）并入库到资源库，后续安装/修复即可像普通库一样复用。
      for (const lib of [...loaderRes.classpath, ...loaderRes.natives]) {
        await this.ingestLoaderLibrary(loaderInstallDir, lib);
      }
      await this.library.saveIndex();
    }
    if (libraries.length === 0) {
      throw new LauncherError(`Minecraft ${mc} 的版本 JSON 没有可用的依赖库`, {
        code: 'VERSION_UNSUPPORTED',
        suggestion: '请更换其它游戏版本。',
      });
    }

    // 4. 资源索引（校验并缓存/入库）
    const assetIndexInfo = vanillaJson.assetIndex;
    if (!assetIndexInfo?.url || !assetIndexInfo.sha1 || !assetIndexInfo.id) {
      throw new LauncherError(`Minecraft ${mc} 的版本 JSON 缺少资源索引信息`, {
        code: 'VERSION_UNSUPPORTED',
        suggestion: '请更换其它游戏版本。',
      });
    }
    await this.mojang.getAssetIndex(assetIndexInfo, { signal });

    // 5. 日志配置
    let logging: ProfileLock['logging'];
    const loggingClient = vanillaJson.logging?.client;
    if (loggingClient?.file?.url) {
      logging = {
        argument: loggingClient.argument,
        sha1: loggingClient.file.sha1.toLowerCase(),
        size: loggingClient.file.size,
        url: loggingClient.file.url,
        name: loggingClient.file.id,
      };
    }

    // 6. JVM 要求
    const javaVersion = vanillaJson.javaVersion ?? { component: 'jre-legacy', majorVersion: 8 };

    // 7. 模组 / 资源包
    const mods = await this.resolveRequirements(profile.mods, 'mod', mc, profile.loader.type, { signal });
    const resourcepacks = await this.resolveRequirements(profile.resourcepacks, 'resourcepack', mc, profile.loader.type, { signal });

    // 8. 生效版本 JSON、加载器 profile 入库
    const effectiveSha1 = await this.library.addBuffer(Buffer.from(JSON.stringify(effectiveJson), 'utf8'), {
      kind: 'effective_version',
      name: `${profile.id}:${effectiveJson.id}`,
    });
    let loaderProfileSha1: string | undefined;
    if (loaderProfileRaw) {
      loaderProfileSha1 = sha1Hex(loaderProfileRaw);
      if (!(await this.library.hasObject(loaderProfileSha1, Buffer.byteLength(loaderProfileRaw, 'utf8')))) {
        await this.library.putBufferWithHash(Buffer.from(loaderProfileRaw, 'utf8'), loaderProfileSha1, {
          kind: 'loader_profile',
          name: `${profile.loader.type}-${mc}-${loaderVersion ?? ''}`,
        });
      }
    }
    await this.library.saveIndex();

    const lock: ProfileLock = {
      resolvedAt: new Date().toISOString(),
      platform: this.platform.runtimePlatformKey,
      minecraft: {
        version: mc,
        versionJsonSha1: versionEntry.sha1.toLowerCase(),
        client: { url: clientInfo.url, sha1: clientInfo.sha1.toLowerCase(), size: clientInfo.size },
        assetIndex: {
          id: assetIndexInfo.id,
          sha1: assetIndexInfo.sha1.toLowerCase(),
          url: assetIndexInfo.url,
          totalSize: assetIndexInfo.totalSize,
        },
        java: { component: javaVersion.component, majorVersion: javaVersion.majorVersion },
      },
      loader: {
        type: profile.loader.type,
        version: loaderVersion,
        effectiveVersionId: effectiveJson.id,
        mainClass: effectiveJson.mainClass,
        profileSha1: loaderProfileSha1,
        effectiveVersionJsonSha1: effectiveSha1,
      },
      libraries: libraries.map(toLockedLibrary),
      natives: natives.map(toLockedLibrary),
      logging,
      mods,
      resourcepacks,
    };
    return lock;
  }

  /** 解析一组模组需求（供服务端模组等复用；不涉及完整 Profile 解析） */
  async resolveModRequirements(
    requirements: Requirement[],
    kind: ProjectKind,
    mcVersion: string,
    loaderType: Profile['loader']['type'],
    options?: { signal?: AbortSignal },
  ): Promise<LockedModFile[]> {
    return this.resolveRequirements(requirements, kind, mcVersion, loaderType, options);
  }

  private async resolveRequirements(
    requirements: Requirement[],
    kind: ProjectKind,
    mcVersion: string,
    loaderType: Profile['loader']['type'],
    options?: { signal?: AbortSignal },
  ): Promise<LockedModFile[]> {
    if (requirements.length === 0) return [];
    if (kind === 'mod' && loaderType === 'vanilla') {
      throw new LauncherError('原版配置不能添加模组', {
        code: 'LOADER_REQUIRED',
        suggestion: '请把配置的加载器改为 Fabric / Forge / NeoForge，或移除模组后重试。',
      });
    }
    const projectCache = new Map<string, ModrinthProject>();
    const results: LockedModFile[] = [];
    const seen = new Set<string>();
    const queue: QueueItem[] = requirements.map((req) => ({ req }));

    while (queue.length > 0) {
      const item = queue.shift()!;
      const req: Requirement = item.req;
      const resolved: ResolvedRequirement =
        req.source === 'local'
          ? this.resolveLocal(req, item.dependencyOf)
          : req.source === 'curseforge'
            ? await this.resolveCurseForge(req, kind, mcVersion, loaderType, item.dependencyOf, options)
            : await this.resolveModrinth(req, kind, mcVersion, loaderType, projectCache, item.dependencyOf, options);
      const lock = resolved.lock;
      const keyById = `${lock.source}:id:${(lock.projectId ?? lock.project).toLowerCase()}`;
      const keyBySlug = `${lock.source}:slug:${lock.project.toLowerCase()}`;
      if (seen.has(keyById) || seen.has(keyBySlug)) continue;
      seen.add(keyById);
      seen.add(keyBySlug);
      results.push(lock);

      // 收集必需依赖（仅模组）
      if (kind === 'mod') {
        if (req.source === 'modrinth' && resolved.modrinthVersion) {
          for (const dep of resolved.modrinthVersion.dependencies ?? []) {
            if (dep.dependency_type !== 'required') continue;
            if (!dep.project_id && !dep.version_id) continue;
            queue.push({
              req: {
                source: 'modrinth',
                project: dep.project_id ?? dep.version_id ?? '',
                projectId: dep.project_id ?? undefined,
                mode: dep.version_id ? 'pinned' : 'auto',
                pinnedVersionId: dep.version_id ?? undefined,
                channel: 'release',
              },
              dependencyOf: lock.project,
            });
          }
        }
        if (req.source === 'curseforge' && resolved.cfFile) {
          for (const dep of resolved.cfFile.dependencies ?? []) {
            if (dep.relationType !== 3) continue;
            queue.push({
              req: { source: 'curseforge', project: String(dep.modId), mode: 'auto', channel: 'release' },
              dependencyOf: lock.project,
            });
          }
        }
      }
    }
    return results;
  }

  private async getModrinthProject(projectIdOrSlug: string, cache: Map<string, ModrinthProject>, signal?: AbortSignal): Promise<ModrinthProject> {
    const key = projectIdOrSlug.toLowerCase();
    const cached = cache.get(key);
    if (cached) return cached;
    const project = await this.modrinth.getProject(projectIdOrSlug, { signal });
    cache.set(key, project);
    cache.set(project.id.toLowerCase(), project);
    cache.set(project.slug.toLowerCase(), project);
    return project;
  }

  /**
   * 把 Forge / NeoForge 安装器生成的依赖库（<installDir>/libraries/<path>）校验并入库到资源库。
   * 资源库已有对象时直接复用；本地文件缺失时：有远程地址的留待安装阶段下载（需有哈希），无地址的报可读错误。
   */
  private async ingestLoaderLibrary(installDir: string, lib: ResolvedLibraryFile): Promise<void> {
    const expected = {
      sha1: lib.sha1?.toLowerCase(),
      sha256: lib.sha256?.toLowerCase(),
      sha512: lib.sha512?.toLowerCase(),
      md5: lib.md5?.toLowerCase(),
    };
    const primary = primaryHash(expected);
    if (primary) {
      const existing = await this.library.statObject(primary.hash);
      if (existing.exists && (lib.size === undefined || existing.size === lib.size)) return;
    }
    const localFile = path.join(installDir, 'libraries', ...lib.path.split('/'));
    let buffer: Buffer | null = null;
    try {
      buffer = await fsp.readFile(localFile);
    } catch {
      buffer = null;
    }
    if (!buffer) {
      if (!lib.url) {
        throw new LauncherError(`加载器生成的依赖库缺失：${lib.name}`, {
          code: 'LOADER_LIBRARY_MISSING',
          suggestion: '请重新解析配置（会重新运行加载器安装器补全文件）；若仍失败请查看 logs/launcher.log。',
        });
      }
      if (!primary) {
        throw new LauncherError(`依赖库缺少校验哈希，且安装器未在本地生成该文件：${lib.name}`, {
          code: 'MISSING_HASH',
          suggestion: '请重新解析配置以重新运行加载器安装器；若仍失败请更换加载器版本。',
        });
      }
      // 安装阶段会从 lib.url 下载并校验哈希
      return;
    }
    const actual = hashBuffer(buffer, ['sha1', 'sha256', 'sha512', 'md5']);
    for (const algo of ['sha1', 'sha256', 'sha512', 'md5'] as const) {
      if (expected[algo] && actual[algo] !== expected[algo]) {
        throw new LauncherError(`加载器依赖库哈希校验失败：${lib.name}（${algo.toUpperCase()} 不一致）`, {
          code: 'LOADER_LIBRARY_MISMATCH',
          suggestion: '安装器生成的文件可能与版本 JSON 不一致；请重新解析配置（重新运行安装器），若仍失败请更换加载器版本。',
          details: { expected: expected[algo], actual: actual[algo] },
        });
      }
    }
    lib.sha1 = actual.sha1;
    lib.sha256 = actual.sha256;
    lib.sha512 = actual.sha512;
    lib.size = buffer.byteLength;
    // 注意：必须真正把安装器生成的文件写入 CAS（此前仅 registerObject 会导致安装阶段在资源库中找不到对象）
    await this.library.addBuffer(buffer, { kind: 'loader_library', name: lib.name, source: 'loader', algo: primary?.algo ?? 'sha1' });
    await this.library.saveIndex();
  }

  /** 本地导入文件：直接使用导入时保存的哈希与元数据，不访问网络 */
  private resolveLocal(req: Requirement, dependencyOf: string | undefined): ResolvedRequirement {
    const local = req.local;
    if (!local) {
      throw new LauncherError(`本地导入条目「${req.title ?? req.project}」缺少文件信息`, {
        code: 'PROFILE_INVALID',
        suggestion: '请移除该条目并重新导入本地文件。',
      });
    }
    const lock: LockedModFile = {
      source: 'local',
      project: req.project,
      projectId: local.sha1,
      title: req.title ?? local.modId ?? local.filename,
      versionId: local.sha1,
      versionNumber: local.version ?? 'local',
      versionType: 'unknown',
      filename: local.filename,
      url: '',
      sha1: local.sha1,
      sha512: local.sha512,
      size: local.size,
      loaders: local.format ? [local.format] : [],
      mode: 'pinned',
      local,
      ...(local.side ? { side: local.side } : {}),
    };
    if (dependencyOf) lock.dependencyOf = dependencyOf;
    return { lock };
  }

  private async resolveModrinth(
    req: Requirement,
    kind: ProjectKind,
    mcVersion: string,
    loaderType: Profile['loader']['type'],
    projectCache: Map<string, ModrinthProject>,
    dependencyOf: string | undefined,
    options?: { signal?: AbortSignal },
  ): Promise<ResolvedRequirement> {
    const signal = options?.signal;
    const loaderName = loaderType === 'vanilla' ? undefined : loaderType;
    const channel: StabilityChannel = req.channel ?? 'release';
    const displayName = req.title ?? req.project;

    let version: ModrinthVersion;
    let project: ModrinthProject;
    let forceReasons: string[] = [];

    if (req.mode === 'pinned' && req.pinnedVersionId) {
      version = await this.modrinth.getVersion(req.pinnedVersionId, { signal });
      const versionProject = await this.getModrinthProject(version.project_id, projectCache, signal);
      if (req.projectId && req.projectId.toLowerCase() !== version.project_id.toLowerCase()) {
        throw new LauncherError(`固定的版本 ${req.pinnedVersionId} 不属于项目「${displayName}」`, {
          code: 'VERSION_PROJECT_MISMATCH',
          suggestion: '请重新展开手动覆盖并选择正确的版本。',
        });
      }
      if (kind === 'mod') {
        if (!loaderName || loaderType === 'vanilla') {
          throw new LauncherError('原版配置不能添加模组', {
            code: 'LOADER_REQUIRED',
            suggestion: '请把配置的加载器改为 Fabric / Forge / NeoForge，或移除模组。',
          });
        }
      }
      // 手动覆盖允许选择任意版本：仅记录不匹配原因（启动时警告，真正是否报错由游戏/加载器决定）；
      // 大版本族相同（如 26.4 与 26.4.1）视为匹配，不记入强制原因。
      const mcMatch = gameVersionMatch(version.game_versions, mcVersion);
      if (mcMatch === 'none') {
        forceReasons.push(`所选版本未声明支持 Minecraft ${mcVersion}（声明支持：${version.game_versions?.join('、') || '未知'}）`);
      }
      if (kind === 'mod' && loaderName && !version.loaders?.includes(loaderName)) {
        forceReasons.push(`所选版本未声明支持加载器 ${loaderName}（声明支持：${version.loaders?.join('、') || '未知'}）`);
      }
      project = versionProject;
    } else {
      const projectIdent = req.project || req.projectId || '';
      // 先取项目信息（校验项目类型并展示标题）
      project = await this.getModrinthProject(projectIdent, projectCache, signal);
      if (dependencyOf === undefined && project.project_type !== kind) {
        const actual = project.project_type === 'resourcepack' ? '资源包' : project.project_type === 'mod' ? '模组' : project.project_type;
        const target = kind === 'mod' ? '模组' : '资源包';
        throw new LauncherError(`「${project.title}」是${actual}，不能添加到${target}列表`, {
          code: 'PROJECT_TYPE_MISMATCH',
          suggestion: `请将「${project.title}」添加到对应的列表中。`,
        });
      }
      const versions = await this.modrinth.listVersions(project.id, { signal });
      let picked = selectVersionForProfile(versions, { mcVersion, loader: loaderName, projectKind: kind, channel });
      if (!picked) {
        // 诊断：区分“完全没有匹配版本”与“只有 beta/alpha”
        const all = await this.modrinth.listVersions(project.id, { signal });
        const matching = filterVersionsForProfile(all, { mcVersion, loader: loaderName, projectKind: kind });
        if (matching.length === 0) {
          throw new LauncherError(
            `「${project.title}」没有适用于 Minecraft ${mcVersion}${loaderName && kind === 'mod' ? ` + ${loaderName}` : ''} 的版本`,
            {
              code: 'NO_MATCHING_VERSION',
              suggestion: '自动匹配会接受精确版本与同大版本族（如 26.4 与 26.4.1）；该模组暂未声明支持当前 MC 大版本或加载器。可展开手动覆盖选择任意版本强制使用，或更换游戏版本/加载器/移除该模组。',
            },
          );
        }
        const available = [...new Set(matching.map((v) => v.version_type))].join('、');
        throw new LauncherError(
          `「${project.title}」在 Minecraft ${mcVersion} 下没有 ${channel} 通道的版本（现有通道：${available}）`,
          {
            code: 'NO_RELEASE_VERSION',
            suggestion: `展开「${project.title}」的手动覆盖，改选可用的 ${available} 版本，或把自动通道调整为更低稳定级别后重新解析。`,
          },
        );
      }
      version = picked;
    }

    const file = pickPrimaryFile(version);
    if (!file) {
      throw new LauncherError(`「${project.title}」的版本 ${version.version_number} 没有可下载的文件`, {
        code: 'MOD_FILE_MISSING',
        suggestion: '请改选其它版本，或联系模组作者。',
      });
    }
    const sha1 = normalizeHash(file.hashes?.sha1);
    const sha512 = normalizeHash(file.hashes?.sha512);
    if (!sha1 && !sha512) {
      throw new LauncherError(`「${project.title}」的版本文件缺少校验哈希，无法安全下载`, {
        code: 'MISSING_HASH',
        suggestion: '请改选其它版本。',
      });
    }

    const lock: LockedModFile = {
      source: 'modrinth',
      project: project.slug || req.project,
      projectId: project.id,
      title: project.title,
      versionId: version.id,
      versionNumber: version.version_number,
      versionType: version.version_type,
      filename: file.filename,
      url: file.url,
      sha1,
      sha512,
      size: file.size,
      gameVersions: version.game_versions,
      loaders: version.loaders,
      mode: req.mode,
      channel: req.mode === 'auto' ? channel : undefined,
    };
    if (kind === 'mod') lock.side = modSideFromModrinth(project);
    if (forceReasons.length > 0) lock.forceReasons = forceReasons;
    if (dependencyOf) lock.dependencyOf = dependencyOf;
    return { lock, modrinthVersion: version };
  }

  private async resolveCurseForge(
    req: Requirement,
    kind: ProjectKind,
    mcVersion: string,
    loaderType: Profile['loader']['type'],
    dependencyOf: string | undefined,
    options?: { signal?: AbortSignal },
  ): Promise<ResolvedRequirement> {
    const signal = options?.signal;
    const cf = this.getCurseForge();
    const loaderName = loaderType === 'vanilla' ? null : cfLoaderName(loaderType);
    const loaderTypeCode = loaderType === 'vanilla' ? null : cfLoaderType(loaderType);
    const channel: StabilityChannel = req.channel ?? 'release';
    const displayName = req.title ?? req.project;

    let mod: CfMod;
    const numericId = /^\d+$/.test(req.project) || (req.projectId && /^\d+$/.test(req.projectId) && req.project === req.projectId);
    if (numericId) {
      mod = await cf.getMod(req.projectId ?? req.project, { signal });
    } else {
      const found = await cf.getModBySlug(req.project, { signal });
      if (!found) {
        throw new LauncherError(`CurseForge 上找不到模组「${req.project}」`, {
          code: 'PROJECT_NOT_FOUND',
          suggestion: '请确认模组 slug 是否正确，以及 CurseForge API Key 是否有效；也可以改用 Modrinth 来源。',
        });
      }
      mod = found;
    }

    let file: CfFile;
    let forceReasons: string[] = [];
    if (req.mode === 'pinned' && req.pinnedVersionId) {
      file = await cf.getFile(mod.id, req.pinnedVersionId, { signal });
      // 手动覆盖允许任意文件：仅记录不匹配原因（启动时警告）
      if (gameVersionMatch(file.gameVersions, mcVersion) === 'none') {
        forceReasons.push(`所选文件未声明支持 Minecraft ${mcVersion}（声明支持：${(file.gameVersions ?? []).join('、') || '未知'}）`);
      }
      if (kind === 'mod' && loaderName) {
        const cfLoader = cfLoaderName(loaderName);
        if (cfLoader && !(file.gameVersions ?? []).some((v) => v.toLowerCase() === cfLoader.toLowerCase())) {
          forceReasons.push(`所选文件未声明支持加载器 ${loaderName}（声明支持：${(file.gameVersions ?? []).join('、') || '未知'}）`);
        }
      }
    } else {
      // 不按 gameVersion 过滤 API 结果，改由客户端使用大版本匹配（精确优先）筛选
      const files = await cf.listFiles(mod.id, { modLoaderType: loaderTypeCode ?? undefined, pageSize: 50, signal });
      const matching = files.filter((f) => cfFileMatches(f, mcVersion, kind === 'mod' ? loaderName : null, kind));
      const minRank = channelRank(channel);
      const allowed = matching
        .filter((f) => cfStabilityRank(f.releaseType) >= minRank)
        .sort((a, b) => {
          const aExact = gameVersionMatch(a.gameVersions, mcVersion) === 'exact' ? 1 : 0;
          const bExact = gameVersionMatch(b.gameVersions, mcVersion) === 'exact' ? 1 : 0;
          return bExact - aExact || Date.parse(b.fileDate) - Date.parse(a.fileDate);
        });
      if (allowed.length === 0) {
        if (matching.length === 0) {
          throw new LauncherError(
            `「${mod.name}」没有适用于 Minecraft ${mcVersion}${loaderName && kind === 'mod' ? ` + ${loaderName}` : ''} 的文件`,
            {
              code: 'NO_MATCHING_VERSION',
              suggestion: '自动匹配会接受精确版本与同大版本族（如 26.4 与 26.4.1）；该模组暂未声明支持当前 MC 大版本或加载器。可展开手动覆盖选择任意文件强制使用，或更换版本/加载器/移除该模组。',
            },
          );
        }
        throw new LauncherError(`「${mod.name}」在 Minecraft ${mcVersion} 下没有 ${channel} 通道的文件`, {
          code: 'NO_RELEASE_VERSION',
          suggestion: '展开该模组的手动覆盖，改选 beta/alpha 文件，或调整自动通道。',
        });
      }
      file = allowed[0]!;
    }

    const downloadUrl = file.downloadUrl ?? (await cf.getDownloadUrl(mod.id, file.id, { signal }));
    const { sha1, md5 } = cfFileHashes(file);
    if (!sha1 && !md5) {
      throw new LauncherError(`「${mod.name}」的文件 ${file.displayName} 缺少校验哈希，无法安全下载`, {
        code: 'MISSING_HASH',
        suggestion: '请改选其它文件版本。',
      });
    }

    const lock: LockedModFile = {
      source: 'curseforge',
      project: mod.slug || String(mod.id),
      projectId: String(mod.id),
      title: mod.name,
      versionId: String(file.id),
      versionNumber: file.displayName || file.fileName,
      versionType: cfReleaseTypeName(file.releaseType),
      filename: file.fileName,
      url: downloadUrl,
      sha1,
      md5,
      size: file.fileLength || undefined,
      gameVersions: file.gameVersions,
      loaders: loaderName ? [loaderName] : [],
      mode: req.mode,
      channel: req.mode === 'auto' ? channel : undefined,
    };
    if (forceReasons.length > 0) lock.forceReasons = forceReasons;
    if (dependencyOf) lock.dependencyOf = dependencyOf;
    void displayName;
    return { lock, cfFile: file };
  }
}

export function describeResolveError(error: unknown): string {
  if (error instanceof LauncherError) return error.suggestion ? `${error.message} ${error.suggestion}` : error.message;
  return errorMessage(error);
}
