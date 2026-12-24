import { LauncherError } from '../errors';
import type { StabilityChannel } from '../modrinth/select';
import { normalizeHash } from '../net/downloader';

export type LoaderType = 'vanilla' | 'fabric' | 'forge' | 'neoforge';
export type SupportedLoaderType = 'vanilla' | 'fabric';
export type ModSource = 'modrinth' | 'curseforge' | 'local';

/** 模组适用侧：仅客户端 / 仅服务端 / 双端 / 未知 */
export type ModSide = 'client' | 'server' | 'both' | 'unknown';

export function normalizeModSide(value: unknown): ModSide | undefined {
  return value === 'client' || value === 'server' || value === 'both' || value === 'unknown' ? value : undefined;
}

export function modSideLabel(side: ModSide | undefined | null): string {
  switch (side) {
    case 'client':
      return '仅客户端';
    case 'server':
      return '仅服务端';
    case 'both':
      return '客户端 + 服务端';
    case 'unknown':
      return '未知';
    default:
      return '未知';
  }
}

/** Fabric 的 environment 字段：client / server / *（缺省或无效按 * 处理，即双端） */
export function modSideFromFabricEnvironment(value: unknown): ModSide {
  if (value === 'client') return 'client';
  if (value === 'server') return 'server';
  return 'both';
}

/** Modrinth 项目的 client_side / server_side（required / optional / unsupported）→ 适用侧 */
export function modSideFromModrinth(project: { client_side?: string | null; server_side?: string | null }): ModSide {
  const c = typeof project.client_side === 'string' ? project.client_side.toLowerCase() : '';
  const sv = typeof project.server_side === 'string' ? project.server_side.toLowerCase() : '';
  if (!c && !sv) return 'unknown';
  const clientOk = c === 'required' || c === 'optional';
  const serverOk = sv === 'required' || sv === 'optional';
  if (clientOk && serverOk) return 'both';
  if (clientOk) return 'client';
  if (serverOk) return 'server';
  return 'unknown';
}

/** 本地导入的模组 / 资源包文件信息（导入时已检查版本并保存到资源库） */
export interface LocalFileInfo {
  filename: string;
  sha1: string;
  sha512?: string;
  size: number;
  /** 识别出的格式：fabric / quilt / forge / neoforge / resourcepack */
  format?: string;
  modId?: string;
  version?: string;
  /** 模组适用侧（仅客户端 / 仅服务端 / 双端 / 未知）；资源包无此字段 */
  side?: ModSide;
  /** 是否在版本/加载器不匹配时被用户强制导入（启动时若真的不兼容由游戏报错） */
  allowIncompatible?: boolean;
  reasons?: string[];
}
type RequirementKind = 'mod' | 'resourcepack';
export type StorageStrategy = 'copy' | 'shared';

/** 用户对某个模组/资源包的声明：可以只指定项目名（auto），也可以手动固定具体版本（pinned） */
export interface Requirement {
  source: ModSource;
  /** Modrinth: slug 或项目 ID；CurseForge: slug 或数字 modId */
  project: string;
  /** 已知的规范项目 ID（Modrinth project_id / CurseForge modId） */
  projectId?: string;
  /** 展示用标题（缓存） */
  title?: string;
  mode: 'auto' | 'pinned';
  /** auto 模式下的最低稳定通道，默认 release（只选 release 版本） */
  channel?: StabilityChannel;
  /** pinned 模式：Modrinth version id 或 CurseForge file id；本地导入时为文件 sha1 */
  pinnedVersionId?: string;
  pinnedVersionNumber?: string;
  /** source === 'local' 时的本地文件元数据 */
  local?: LocalFileInfo;
}

export interface LockedModFile {
  source: ModSource;
  /** 项目 slug（用于展示与覆盖） */
  project: string;
  projectId?: string;
  title: string;
  versionId: string;
  versionNumber: string;
  versionType: 'release' | 'beta' | 'alpha' | 'unknown';
  filename: string;
  url: string;
  sha1?: string;
  sha512?: string;
  md5?: string;
  size?: number;
  gameVersions?: string[];
  loaders?: string[];
  /** 来源方式：自动选择或用户手动固定 */
  mode: 'auto' | 'pinned';
  /** auto 模式下解析时使用的最低稳定通道（用于判断锁文件是否过期） */
  channel?: StabilityChannel;
  /** 若该条目是自动解决的必需依赖，记录上游模组 slug */
  dependencyOf?: string;
  /** 本地导入文件（source === 'local'） */
  local?: LocalFileInfo;
  /** 模组适用侧（Modrinth 项目元数据 / 本地导入元数据） */
  side?: ModSide;
  /** 手动覆盖选择的不匹配版本原因（MC 大版本不匹配 / 加载器不匹配等；启动时仅警告，不阻止） */
  forceReasons?: string[];
}

export interface LockedLibrary {
  name: string;
  path: string;
  url: string;
  sha1?: string;
  sha256?: string;
  sha512?: string;
  md5?: string;
  size?: number;
  source: 'minecraft' | 'loader';
  isNativeExtract?: boolean;
  extractExclude?: string[];
  /** 无远程地址、由加载器安装器生成的库（如 Forge client jar） */
  localArtifact?: boolean;
}

export interface ProfileLock {
  resolvedAt: string;
  platform: string;
  minecraft: {
    version: string;
    versionJsonSha1: string;
    client: { url: string; sha1: string; size: number };
    assetIndex: { id: string; sha1: string; url: string; totalSize?: number };
    java: { component?: string; majorVersion: number };
  };
  loader: {
    type: LoaderType;
    version?: string;
    effectiveVersionId: string;
    mainClass: string;
    profileSha1?: string;
    effectiveVersionJsonSha1: string;
  };
  /** 完整的 classpath 依赖库（原版 + 加载器，已按平台与 rules 过滤） */
  libraries: LockedLibrary[];
  /** 旧版 natives jar（需要解压），现代版本为空 */
  natives: LockedLibrary[];
  logging?: { argument: string; sha1: string; size: number; url: string; name: string };
  mods: LockedModFile[];
  resourcepacks: LockedModFile[];
}

export interface Profile {
  formatVersion: 1;
  id: string;
  name: string;
  side: 'client';
  minecraft: string;
  loader: { type: LoaderType; version?: string };
  mods: Requirement[];
  resourcepacks: Requirement[];
  java: { path?: string; minMemoryMb?: number; maxMemoryMb?: number; extraArgs: string[] };
  resolution?: { width: number; height: number } | null;
  storage: { strategy: StorageStrategy };
  /** 可选：自定义实例（游戏）目录；留空使用 <数据目录>/instances/<id> */
  instanceDir?: string;
  createdAt: string;
  updatedAt: string;
  locked?: ProfileLock;
}

const LOADER_TYPES: LoaderType[] = ['vanilla', 'fabric', 'forge', 'neoforge'];
const SOURCES: ModSource[] = ['modrinth', 'curseforge', 'local'];
const CHANNELS: StabilityChannel[] = ['release', 'beta', 'alpha'];

export interface ProfileInput {
  id?: string;
  name: string;
  minecraft: string;
  loader?: { type?: LoaderType; version?: string };
  mods?: Partial<Requirement>[];
  resourcepacks?: Partial<Requirement>[];
  java?: Partial<Profile['java']>;
  resolution?: { width: number; height: number } | null;
  storage?: Partial<Profile['storage']>;
}

function invalid(message: string, suggestion?: string): LauncherError {
  return new LauncherError(message, { code: 'PROFILE_INVALID', suggestion });
}

export function normalizeRequirement(raw: unknown, kind: RequirementKind): Requirement {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const project = typeof input.project === 'string' ? input.project.trim() : '';
  if (!project) {
    throw invalid(`${kind === 'mod' ? '模组' : '资源包'}条目缺少项目名（project）`);
  }
  const source = (typeof input.source === 'string' && SOURCES.includes(input.source as ModSource) ? input.source : 'modrinth') as ModSource;
  const mode = input.mode === 'pinned' ? 'pinned' : 'auto';
  const channel = typeof input.channel === 'string' && CHANNELS.includes(input.channel as StabilityChannel) ? (input.channel as StabilityChannel) : undefined;
  const requirement: Requirement = { source, project, mode };
  if (typeof input.projectId === 'string' && input.projectId) requirement.projectId = input.projectId;
  if (typeof input.title === 'string' && input.title) requirement.title = input.title;

  if (source === 'local') {
    const raw = (input.local && typeof input.local === 'object' ? input.local : {}) as Record<string, unknown>;
    const filename = typeof raw.filename === 'string' ? raw.filename.trim() : '';
    const sha1 = normalizeHash(typeof raw.sha1 === 'string' ? raw.sha1 : undefined);
    if (!filename || !sha1) {
      throw invalid(`本地导入条目「${requirement.title ?? project}」缺少文件名或 SHA1`);
    }
    const local: LocalFileInfo = {
      filename,
      sha1,
      size: typeof raw.size === 'number' && raw.size >= 0 ? Math.round(raw.size) : 0,
    };
    const sha512 = normalizeHash(typeof raw.sha512 === 'string' ? raw.sha512 : undefined);
    if (sha512) local.sha512 = sha512;
    if (typeof raw.format === 'string' && raw.format) local.format = raw.format;
    if (typeof raw.modId === 'string' && raw.modId) local.modId = raw.modId;
    if (typeof raw.version === 'string' && raw.version) local.version = raw.version;
    const side = normalizeModSide(raw.side);
    if (side && kind === 'mod') local.side = side;
    if (raw.allowIncompatible === true) local.allowIncompatible = true;
    if (Array.isArray(raw.reasons)) local.reasons = raw.reasons.filter((r): r is string => typeof r === 'string');
    requirement.mode = 'pinned';
    requirement.local = local;
    requirement.pinnedVersionId = sha1;
    requirement.pinnedVersionNumber = local.version ?? 'local';
    return requirement;
  }

  if (channel) requirement.channel = channel;
  if (typeof input.pinnedVersionId === 'string' && input.pinnedVersionId) requirement.pinnedVersionId = input.pinnedVersionId;
  if (typeof input.pinnedVersionNumber === 'string' && input.pinnedVersionNumber) requirement.pinnedVersionNumber = input.pinnedVersionNumber;
  if (mode === 'pinned' && !requirement.pinnedVersionId) {
    throw invalid(`「${requirement.title ?? project}」已设为手动固定版本，但缺少具体版本 ID（pinnedVersionId）`);
  }
  return requirement;
}

function normalizeRequirementList(raw: unknown, kind: RequirementKind): Requirement[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => normalizeRequirement(item, kind));
}

export function normalizeLoader(raw: unknown): Profile['loader'] {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const type = (typeof input.type === 'string' && LOADER_TYPES.includes(input.type as LoaderType) ? input.type : 'vanilla') as LoaderType;
  const version = typeof input.version === 'string' && input.version.trim() ? input.version.trim() : undefined;
  return version ? { type, version } : { type };
}

/** 从任意输入（新建立或磁盘读取）构造规范化的 Profile，并做人类可读的校验 */
export function normalizeProfile(raw: unknown, options?: { id?: string }): Profile {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) throw invalid('配置名称不能为空', '请输入配置名称。');
  const minecraft = typeof input.minecraft === 'string' ? input.minecraft.trim() : '';
  if (!minecraft) throw invalid('必须指定 Minecraft 版本', '请在配置中选择一个 Minecraft 版本（如 26.4.1）。');
  const idRaw = options?.id ?? (typeof input.id === 'string' && input.id.trim() ? input.id.trim() : '');
  if (!idRaw) throw invalid('配置缺少 ID');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(idRaw)) {
    throw invalid(`配置 ID 不合法：${idRaw}`, 'ID 只能包含字母、数字、点、下划线和连字符。');
  }

  const loader = normalizeLoader(input.loader);
  const javaInput = (input.java && typeof input.java === 'object' ? input.java : {}) as Record<string, unknown>;
  const java: Profile['java'] = {
    extraArgs: Array.isArray(javaInput.extraArgs) ? javaInput.extraArgs.filter((x): x is string => typeof x === 'string') : [],
  };
  if (typeof javaInput.path === 'string' && javaInput.path.trim()) java.path = javaInput.path.trim();
  if (typeof javaInput.minMemoryMb === 'number' && Number.isFinite(javaInput.minMemoryMb)) java.minMemoryMb = Math.max(128, Math.round(javaInput.minMemoryMb));
  if (typeof javaInput.maxMemoryMb === 'number' && Number.isFinite(javaInput.maxMemoryMb)) java.maxMemoryMb = Math.max(256, Math.round(javaInput.maxMemoryMb));
  if (java.minMemoryMb !== undefined && java.maxMemoryMb !== undefined && java.minMemoryMb > java.maxMemoryMb) {
    throw invalid(`最小内存（${java.minMemoryMb} MB）不能大于最大内存（${java.maxMemoryMb} MB）`, '请调整 JVM 内存设置。');
  }

  let resolution: Profile['resolution'] = null;
  if (input.resolution && typeof input.resolution === 'object') {
    const r = input.resolution as Record<string, unknown>;
    if (typeof r.width === 'number' && typeof r.height === 'number' && r.width >= 320 && r.height >= 240) {
      resolution = { width: Math.round(r.width), height: Math.round(r.height) };
    }
  }

  const storageInput = (input.storage && typeof input.storage === 'object' ? input.storage : {}) as Record<string, unknown>;
  const storage: Profile['storage'] = { strategy: storageInput.strategy === 'shared' ? 'shared' : 'copy' };
  const instanceDir = typeof input.instanceDir === 'string' && input.instanceDir.trim() ? input.instanceDir.trim() : undefined;

  const now = new Date().toISOString();
  const profile: Profile = {
    formatVersion: 1,
    id: idRaw,
    name,
    side: 'client',
    minecraft,
    loader,
    mods: normalizeRequirementList(input.mods, 'mod'),
    resourcepacks: normalizeRequirementList(input.resourcepacks, 'resourcepack'),
    java,
    resolution,
    storage,
    createdAt: typeof input.createdAt === 'string' ? input.createdAt : now,
    updatedAt: typeof input.updatedAt === 'string' ? input.updatedAt : now,
  };
  if (instanceDir) profile.instanceDir = instanceDir;
  if (input.locked && typeof input.locked === 'object') {
    profile.locked = input.locked as ProfileLock;
  }
  return profile;
}

export function slugifyProfileId(name: string): string {
  const ascii = name
    .normalize('NFKD')
    .replace(/[^\x00-\x7F]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (ascii.length >= 2) return ascii.slice(0, 40);
  // 非 ASCII 名称（如纯中文）：使用时间戳生成稳定 ID
  return `profile-${Date.now().toString(36)}`;
}

export function loaderDisplayName(type: LoaderType): string {
  switch (type) {
    case 'vanilla':
      return '原版';
    case 'fabric':
      return 'Fabric';
    case 'forge':
      return 'Forge';
    case 'neoforge':
      return 'NeoForge';
    default:
      return type;
  }
}
