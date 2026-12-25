import fsp from 'node:fs/promises';
import path from 'node:path';
import { errorMessage, LauncherError } from '../errors';
import { inspectImportBytes, pickLibraryFileName, type ImportInspection } from '../importer/inspect';
import type { JobProgress } from '../library/installer';
import { atomicWriteJson, primaryHash, type EnsureObjectSpec, type LibraryObjectMeta, type ResourceLibrary } from '../library/resourceLibrary';
import type { FabricService } from '../loaders/fabric';
import type { ForgeService } from '../loaders/forge';
import type { LoaderInstallerService } from '../loaders/installer';
import type { NeoForgeService } from '../loaders/neoforge';
import { silentLogger, type Logger } from '../logger';
import type { MojangService } from '../mojang/mojangService';
import { collectHashes, type Downloader } from '../net/downloader';
import type { ProfileResolver } from '../profile/resolver';
import {
  normalizeRequirement,
  slugifyProfileId,
  type LoaderType,
  type LockedModFile,
  type Requirement,
} from '../profile/schema';
import type { ServerBuildSummary, ServerProviders, ServerType } from './providers';
import { allocateServerPort, probePortAvailable, setServerPort } from './ports';
import {
  applyServerJavaPatch,
  applyServerPropertiesPatch,
  effectiveServerJavaConfig,
  parseServerPropertiesConfig,
  type ServerConfigPatch,
  type ServerJavaConfig,
  type ServerJavaEffective,
  type ServerPropertiesConfig,
} from './serverConfig';

export interface ServerJarInfo {
  filename: string;
  url: string;
  size?: number;
  sha1?: string;
  sha256?: string;
  md5?: string;
}

/** 服务端启动方式：jar 型直接 -jar；args 型（Forge/NeoForge）使用安装器生成的参数文件 */
export interface ServerLaunchInfo {
  kind: 'jar' | 'args';
  jarFile?: string;
  winArgsFile?: string;
  unixArgsFile?: string;
  shimJar?: string;
}

export interface ServerInstance {
  formatVersion: 2;
  id: string;
  name: string;
  type: ServerType;
  minecraft: string;
  build: string;
  /** Fabric/Forge/NeoForge 的加载器版本 */
  loaderVersion?: string;
  javaMajor?: number;
  jar?: ServerJarInfo;
  hashes?: { primary: string; algo: string };
  launch: ServerLaunchInfo;
  mods: Requirement[];
  lockedMods: LockedModFile[];
  eulaAcceptedAt: string | null;
  /** Java 内存配置（启动命令 -Xms/-Xmx；缺省时使用默认值） */
  java?: ServerJavaConfig;
  createdAt: string;
  updatedAt?: string;
}

export type EulaState = 'accepted' | 'declined' | 'missing';

export interface ServerDetails extends ServerInstance {
  dir: string;
  jarPath?: string;
  propertiesPath: string;
  eulaPath: string;
  modsDir: string;
  eulaState: EulaState;
  /** 从 server.properties 解析的监听端口（缺失时 25565） */
  port: number;
  /** 从 server.properties 解析的主世界目录名（缺失时 world） */
  levelName: string;
  /** 常用服务器配置（server.properties 解析结果） */
  properties: ServerPropertiesConfig;
  /** 生效的 Java 内存配置（最小/最大内存，用于启动命令 -Xms/-Xmx） */
  java: ServerJavaEffective;
}

export interface ServerHooks {
  signal?: AbortSignal;
  jobId?: string;
  onProgress?: (progress: JobProgress) => void;
}

export interface CreateServerInput {
  name: string;
  type: ServerType;
  minecraft: string;
  build?: string;
}

export interface ServerManagerOptions {
  dataDir: string;
  library: ResourceLibrary;
  providers: ServerProviders;
  getDownloader: () => Downloader;
  resolveUrls: (url: string) => string[];
  /** 以下依赖用于模组型服务端（Fabric/Forge/NeoForge）与模组管理；仅经典类型时可省略 */
  resolver?: ProfileResolver;
  loaderInstaller?: () => LoaderInstallerService;
  fabric?: FabricService;
  forge?: ForgeService;
  neoforge?: NeoForgeService;
  mojang?: MojangService;
  /** 端口可用性探测（创建时自动分配端口用；测试可注入） */
  isPortAvailable?: (port: number) => Promise<boolean>;
  logger?: Logger;
}

export const EULA_URL = 'https://aka.ms/MinecraftEULA';

export const EULA_TEMPLATE = `#By changing the setting below to TRUE you are indicating your agreement to our EULA (${EULA_URL}).
# 本启动器不会代替你同意 EULA。请在阅读上述协议后，在启动器界面中显式确认，或自行将 eula=false 改为 eula=true。
eula=false
`;

export function eulaAcceptedContent(timestamp: string): string {
  return `#By changing the setting below to TRUE you are indicating your agreement to our EULA (${EULA_URL}).
# 已由用户在 Lumen Launcher 中显式确认（${timestamp}）。
eula=true
`;
}

export const SERVER_PROPERTIES_TEMPLATE = `# Minecraft server properties（由 Lumen Launcher 生成的模板）
# 完整配置项说明：https://minecraft.wiki/w/Server.properties
server-port=25565
motd=A Minecraft Server
max-players=20
online-mode=true
white-list=false
enforce-whitelist=false
gamemode=survival
difficulty=easy
hardcore=false
pvp=true
allow-nether=true
allow-flight=false
spawn-protection=16
view-distance=10
simulation-distance=10
level-name=world
level-seed=
level-type=minecraft\\:normal
enable-command-block=false
enable-rcon=false
rcon.port=25575
`;

export function parseEulaState(content: string | null): EulaState {
  if (content === null) return 'missing';
  const match = /^\s*eula\s*=\s*(true|false)\s*$/im.exec(content);
  if (!match) return 'declined';
  return match[1]!.toLowerCase() === 'true' ? 'accepted' : 'declined';
}

export function serverTypeSupportsMods(type: ServerType): boolean {
  return type === 'fabric' || type === 'forge' || type === 'neoforge';
}

function relativeSlash(dir: string, target: string): string {
  return path.relative(dir, target).split(path.sep).join('/');
}

/**
 * 服务端实例管理：实例目录位于 <dataDir>/servers/<id>，与客户端实例（instances/）严格分离。
 * 支持 Paper / Purpur / Vanilla / Fabric / Forge / NeoForge；Fabric/Forge/NeoForge 可管理模组（Modrinth/CurseForge/本地导入）。
 * 下载后校验哈希，生成 server.properties 与 eula.txt 模板；eula=true 只能由用户显式确认后写入。
 */
export class ServerManager {
  private readonly dataDir: string;
  private readonly library: ResourceLibrary;
  private readonly providers: ServerProviders;
  private readonly getDownloader: () => Downloader;
  private readonly resolveUrls: (url: string) => string[];
  private readonly resolver?: ProfileResolver;
  private readonly loaderInstaller?: () => LoaderInstallerService;
  private readonly fabric?: FabricService;
  private readonly forge?: ForgeService;
  private readonly neoforge?: NeoForgeService;
  private readonly mojang?: MojangService;
  private readonly isPortAvailable: (port: number) => Promise<boolean>;
  private readonly logger: Logger;

  constructor(options: ServerManagerOptions) {
    this.dataDir = options.dataDir;
    this.library = options.library;
    this.providers = options.providers;
    this.getDownloader = options.getDownloader;
    this.resolveUrls = options.resolveUrls;
    this.resolver = options.resolver;
    this.loaderInstaller = options.loaderInstaller;
    this.fabric = options.fabric;
    this.forge = options.forge;
    this.neoforge = options.neoforge;
    this.mojang = options.mojang;
    this.isPortAvailable = options.isPortAvailable ?? probePortAvailable;
    this.logger = options.logger ?? silentLogger;
  }

  get serversRoot(): string {
    return path.join(this.dataDir, 'servers');
  }

  private requireResolver(): ProfileResolver {
    if (!this.resolver) {
      throw new LauncherError('服务端模组解析器不可用', { code: 'SERVER_LOADER_UNAVAILABLE', suggestion: '请检查启动器初始化。' });
    }
    return this.resolver;
  }

  private requireLoaderDeps(): { installer: LoaderInstallerService; fabric: FabricService; forge: ForgeService; neoforge: NeoForgeService; mojang: MojangService } {
    if (!this.loaderInstaller || !this.fabric || !this.forge || !this.neoforge || !this.mojang) {
      throw new LauncherError('加载器服务端支持未初始化', {
        code: 'SERVER_LOADER_UNAVAILABLE',
        suggestion: '请检查启动器初始化。',
      });
    }
    return {
      installer: this.loaderInstaller(),
      fabric: this.fabric,
      forge: this.forge,
      neoforge: this.neoforge,
      mojang: this.mojang,
    };
  }

  listVersions(type: ServerType): Promise<string[]> {
    if (type === 'fabric' || type === 'forge' || type === 'neoforge') {
      const deps = this.requireLoaderDeps();
      if (type === 'fabric') return deps.fabric.listGameVersions();
      if (type === 'forge') return deps.forge.listMcVersions();
      return deps.neoforge.listMcVersions();
    }
    return this.providers.listVersions(type);
  }

  async listBuilds(type: ServerType, minecraft: string): Promise<ServerBuildSummary[]> {
    if (type === 'fabric') {
      const deps = this.requireLoaderDeps();
      const { loaders } = await deps.fabric.listLoaders(minecraft);
      return loaders.map((loader) => ({ build: loader.version, channel: loader.stable ? 'STABLE' : 'BETA' }));
    }
    if (type === 'forge') {
      const deps = this.requireLoaderDeps();
      const versions = await deps.forge.listVersions(minecraft);
      let recommended: string | undefined;
      try {
        const promos = await deps.forge.promotions();
        recommended = promos[`${minecraft}-recommended`];
      } catch {
        recommended = undefined;
      }
      return versions.map((version) => ({ build: version, channel: version === recommended ? 'RECOMMENDED' : undefined }));
    }
    if (type === 'neoforge') {
      const deps = this.requireLoaderDeps();
      const versions = await deps.neoforge.versionsForMc(minecraft);
      return versions.map((version) => ({ build: version, channel: /-/.test(version) ? 'BETA' : 'STABLE' }));
    }
    return this.providers.listBuilds(type, minecraft);
  }

  private serverDir(id: string): string {
    return path.join(this.serversRoot, id);
  }

  private metaPath(id: string): string {
    return path.join(this.serverDir(id), 'server.json');
  }

  private async readInstance(id: string): Promise<ServerInstance> {
    const metaPath = this.metaPath(id);
    try {
      const raw = JSON.parse(await fsp.readFile(metaPath, 'utf8')) as Partial<ServerInstance> & { formatVersion?: number };
      if (!raw || raw.id !== id) throw new Error('元数据不匹配');
      const launch: ServerLaunchInfo = raw.launch ?? (raw.jar ? { kind: 'jar', jarFile: raw.jar.filename } : { kind: 'jar', jarFile: '' });
      return {
        ...(raw as ServerInstance),
        formatVersion: 2,
        launch,
        mods: Array.isArray(raw.mods) ? raw.mods : [],
        lockedMods: Array.isArray(raw.lockedMods) ? raw.lockedMods : [],
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new LauncherError(`找不到服务端「${id}」`, {
          code: 'SERVER_NOT_FOUND',
          suggestion: '请刷新服务端列表。',
        });
      }
      throw new LauncherError(`服务端元数据损坏：${id}（${errorMessage(error)}）`, {
        code: 'SERVER_METADATA_INVALID',
        suggestion: '该服务端目录可能已损坏；可删除该目录后重新创建。',
        cause: error,
      });
    }
  }

  private async toDetails(instance: ServerInstance): Promise<ServerDetails> {
    const dir = this.serverDir(instance.id);
    const eulaPath = path.join(dir, 'eula.txt');
    const propertiesPath = path.join(dir, 'server.properties');
    let eulaContent: string | null = null;
    try {
      eulaContent = await fsp.readFile(eulaPath, 'utf8');
    } catch {
      eulaContent = null;
    }
    let propertiesContent: string | null = null;
    try {
      propertiesContent = await fsp.readFile(propertiesPath, 'utf8');
    } catch {
      propertiesContent = null;
    }
    const properties = parseServerPropertiesConfig(propertiesContent);
    const java = effectiveServerJavaConfig(instance.java, instance.javaMajor);
    return {
      ...instance,
      dir,
      jarPath: instance.launch.kind === 'jar' && instance.launch.jarFile ? path.join(dir, instance.launch.jarFile) : undefined,
      propertiesPath,
      eulaPath,
      modsDir: path.join(dir, 'mods'),
      eulaState: parseEulaState(eulaContent),
      port: properties.port,
      levelName: properties.levelName,
      properties,
      java,
    };
  }

  async list(): Promise<ServerDetails[]> {
    const entries = await fsp.readdir(this.serversRoot, { withFileTypes: true }).catch(() => []);
    const list: ServerDetails[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        const instance = await this.readInstance(entry.name);
        list.push(await this.toDetails(instance));
      } catch (error) {
        this.logger.warn(`跳过无法读取的服务端目录 ${entry.name}：${errorMessage(error)}`);
      }
    }
    list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return list;
  }

  async get(id: string): Promise<ServerDetails> {
    return this.toDetails(await this.readInstance(id));
  }

  private async allocateId(name: string): Promise<string> {
    const base = slugifyProfileId(name);
    let candidate = base;
    let counter = 2;
    for (;;) {
      try {
        await fsp.access(path.join(this.serverDir(candidate), 'server.json'));
        candidate = `${base}-${counter++}`;
      } catch {
        return candidate;
      }
    }
  }

  async create(input: CreateServerInput, hooks?: ServerHooks): Promise<ServerDetails> {
    const name = (input.name ?? '').trim();
    if (!name) {
      throw new LauncherError('服务端名称不能为空', { code: 'SERVER_INVALID', suggestion: '请输入服务端名称。' });
    }
    const minecraft = (input.minecraft ?? '').trim();
    if (!minecraft) {
      throw new LauncherError('必须指定 Minecraft 版本', { code: 'SERVER_INVALID', suggestion: '请选择要创建服务端的 Minecraft 版本。' });
    }
    // 自动避让端口：从 25565 起选第一个未被已有服务端实例占用且系统空闲的端口
    const existingServers = await this.list().catch(() => [] as ServerDetails[]);
    const usedPorts = new Set(existingServers.map((s) => s.port));
    const allocatedPort = await allocateServerPort(usedPorts, this.isPortAvailable);
    hooks?.onProgress?.({ jobId: hooks.jobId, phase: 'server', label: `已分配服务端端口 ${allocatedPort}（自动避让已占用端口）…`, done: 0, total: 1 });
    const id = await this.allocateId(name);
    const dir = this.serverDir(id);
    await fsp.mkdir(dir, { recursive: true });
    try {
      const built = await this.buildServer(input, minecraft, dir, hooks);
      const propertiesPath = path.join(dir, 'server.properties');
      const eulaPath = path.join(dir, 'eula.txt');
      try {
        await fsp.access(propertiesPath);
      } catch {
        await fsp.writeFile(propertiesPath, setServerPort(SERVER_PROPERTIES_TEMPLATE, allocatedPort), 'utf8');
      }
      await fsp.writeFile(eulaPath, EULA_TEMPLATE, 'utf8');
      const instance: ServerInstance = {
        formatVersion: 2,
        id,
        name,
        type: input.type,
        minecraft,
        build: built.build,
        loaderVersion: built.loaderVersion,
        javaMajor: built.javaMajor,
        jar: built.jar,
        hashes: built.hashes,
        launch: built.launch,
        mods: [],
        lockedMods: [],
        eulaAcceptedAt: null,
        createdAt: new Date().toISOString(),
      };
      await atomicWriteJson(this.metaPath(id), instance);
      await this.library.saveIndex();
      const label =
        built.launch.kind === 'jar' ? built.launch.jarFile : `Forge/NeoForge 参数文件 ${built.launch.winArgsFile ?? ''}`;
      hooks?.onProgress?.({
        jobId: hooks.jobId,
        phase: 'done',
        label: `服务端「${name}」已创建：${label}，端口 ${allocatedPort}，已生成 server.properties 与 eula.txt 模板（未同意 EULA）`,
        done: 1,
        total: 1,
      });
      return this.toDetails(instance);
    } catch (error) {
      // 创建失败时不留下无法识别的半成品目录
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  private async buildServer(
    input: CreateServerInput,
    minecraft: string,
    dir: string,
    hooks?: ServerHooks,
  ): Promise<Pick<ServerInstance, 'build' | 'loaderVersion' | 'javaMajor' | 'jar' | 'hashes' | 'launch'>> {
    if (input.type === 'fabric' || input.type === 'forge' || input.type === 'neoforge') {
      const deps = this.requireLoaderDeps();
      hooks?.onProgress?.({ jobId: hooks.jobId, phase: 'server', label: `解析 ${input.type} ${minecraft} 服务端版本…`, done: 0, total: 1 });
      const { json: vanilla } = await deps.mojang.getVersionJson(minecraft, { signal: hooks?.signal });
      const javaMajor = vanilla.javaVersion?.majorVersion;
      if (input.type === 'fabric') {
        const loaderVersion = input.build?.trim() || (await deps.fabric.latestStableLoader(minecraft));
        await deps.fabric.assertCompatible(minecraft, loaderVersion);
        hooks?.onProgress?.({ jobId: hooks.jobId, phase: 'server', label: `安装 Fabric 服务端 ${loaderVersion}（会下载依赖库，可能需要几分钟）…` });
        const result = await deps.installer.installFabricServer(minecraft, loaderVersion, dir, hooks);
        return {
          build: loaderVersion,
          loaderVersion,
          javaMajor,
          launch: { kind: 'jar', jarFile: path.basename(result.launcherJar) },
        };
      }
      if (input.type === 'forge') {
        const forgeVersion = input.build?.trim() || (await deps.forge.defaultVersion(minecraft));
        await deps.forge.assertCompatible(minecraft, forgeVersion);
        const result = await deps.installer.installForgeServer(minecraft, forgeVersion, dir, hooks);
        return {
          build: forgeVersion,
          loaderVersion: forgeVersion,
          javaMajor,
          launch: {
            kind: 'args',
            winArgsFile: relativeSlash(dir, result.winArgsFile),
            unixArgsFile: relativeSlash(dir, result.unixArgsFile),
            shimJar: relativeSlash(dir, result.shimJar),
          },
        };
      }
      const neoVersion = input.build?.trim() || (await deps.neoforge.defaultVersion(minecraft));
      await deps.neoforge.assertCompatible(minecraft, neoVersion);
      const result = await deps.installer.installNeoForgeServer(minecraft, neoVersion, dir, hooks);
      return {
        build: neoVersion,
        loaderVersion: neoVersion,
        javaMajor,
        launch: {
          kind: 'args',
          winArgsFile: relativeSlash(dir, result.winArgsFile),
          unixArgsFile: relativeSlash(dir, result.unixArgsFile),
        },
      };
    }

    hooks?.onProgress?.({ jobId: hooks.jobId, phase: 'server', label: `解析 ${input.type} ${minecraft} 服务端版本…`, done: 0, total: 1 });
    const option = await this.providers.resolveBuild(input.type, minecraft, input.build);
    const download = option.download;
    const hashes = {
      sha1: download.sha1?.toLowerCase(),
      sha256: download.sha256?.toLowerCase(),
      md5: download.md5?.toLowerCase(),
    };
    const primary = primaryHash(hashes);
    if (!primary) {
      throw new LauncherError(`服务端文件缺少校验哈希，无法安全下载：${download.filename}`, {
        code: 'MISSING_HASH',
        suggestion: '请选择其它构建或服务端类型。',
      });
    }

    const downloader = this.getDownloader();
    const casPath = this.library.objectPath(primary.hash);
    const existing = await this.library.statObject(primary.hash);
    if (!(existing.exists && (download.size === undefined || existing.size === download.size))) {
      const collected = collectHashes(hashes);
      let bytes = 0;
      let lastEmit = 0;
      const bytesTotal = download.size ?? 0;
      hooks?.onProgress?.({
        jobId: hooks.jobId,
        phase: 'server',
        label: `下载 ${download.filename}`,
        done: 0,
        total: 1,
        bytesDone: 0,
        bytesTotal,
      });
      await downloader.downloadOne(
        {
          id: 'server',
          urls: this.resolveUrls(download.url),
          destPath: casPath,
          sha1: collected.sha1,
          sha256: collected.sha256,
          md5: collected.md5,
          size: download.size,
          label: download.filename,
        },
        {
          signal: hooks?.signal,
          onBytes: (delta) => {
            bytes += delta;
            const now = Date.now();
            if (now - lastEmit > 100) {
              lastEmit = now;
              hooks?.onProgress?.({
                jobId: hooks.jobId,
                phase: 'server',
                label: `下载 ${download.filename}`,
                bytesDone: bytes,
                bytesTotal: Math.max(bytesTotal, bytes),
              });
            }
          },
        },
      );
      hooks?.onProgress?.({
        jobId: hooks.jobId,
        phase: 'server',
        label: `下载 ${download.filename}`,
        done: 1,
        total: 1,
        bytesDone: bytes,
        bytesTotal: Math.max(bytesTotal, bytes),
      });
    }
    const casStat = await this.library.statObject(primary.hash);
    await this.library.registerObject({
      hash: primary.hash,
      algo: primary.algo,
      size: casStat.size,
      kind: 'server',
      name: download.filename,
      source: input.type,
      url: download.url,
      verified: true,
    });

    // 严格分离：服务端目录只放服务端文件，使用真实副本
    const jarPath = path.join(dir, download.filename);
    const temp = `${jarPath}.part-${process.pid}`;
    await fsp.copyFile(casPath, temp);
    await fsp.rename(temp, jarPath);

    return {
      build: option.build,
      javaMajor: option.javaMajor,
      jar: {
        filename: download.filename,
        url: download.url,
        size: download.size,
        sha1: hashes.sha1,
        sha256: hashes.sha256,
        md5: hashes.md5,
      },
      hashes: { primary: primary.hash, algo: primary.algo },
      launch: { kind: 'jar', jarFile: download.filename },
    };
  }

  /**
   * 保存服务端常用配置：属性修改写入 server.properties；内存配置写入 server.json（启动命令使用 -Xms/-Xmx）。
   * 运行中的服务端由上层（LauncherContext）拒绝修改，避免 server.properties 被运行中的服务端退出时覆盖。
   */
  async updateServerConfig(id: string, patch: ServerConfigPatch): Promise<ServerDetails> {
    const instance = await this.readInstance(id);
    const propertiesPath = path.join(this.serverDir(id), 'server.properties');
    let currentText: string | null = null;
    try {
      currentText = await fsp.readFile(propertiesPath, 'utf8');
    } catch {
      currentText = null;
    }
    const baseText = currentText ?? SERVER_PROPERTIES_TEMPLATE;
    // 先校验并生成新内容/新内存配置，全部通过后再落盘（避免部分写入）
    const nextPropertiesText = applyServerPropertiesPatch(baseText, patch.properties);
    const currentJava = effectiveServerJavaConfig(instance.java, instance.javaMajor);
    const nextJava = patch.java ? applyServerJavaPatch(currentJava, patch.java) : currentJava;
    if (currentText === null || nextPropertiesText !== baseText) {
      const temp = `${propertiesPath}.tmp-${process.pid}-${Math.random().toString(16).slice(2, 8)}`;
      await fsp.writeFile(temp, nextPropertiesText, 'utf8');
      await fsp.rename(temp, propertiesPath);
    }
    const updated: ServerInstance = {
      ...instance,
      java: { minMemoryMb: nextJava.minMemoryMb, maxMemoryMb: nextJava.maxMemoryMb },
      updatedAt: new Date().toISOString(),
    };
    await atomicWriteJson(this.metaPath(id), updated);
    return this.toDetails(updated);
  }

  /** 删除服务端实例目录（<dataDir>/servers/<id>）；不会删除资源库中共享的对象。必须显式确认。 */
  async deleteServer(id: string, confirmation: { confirmed?: boolean }): Promise<{ id: string }> {
    if (!confirmation || confirmation.confirmed !== true) {
      throw new LauncherError('删除服务端需要显式确认', {
        code: 'DELETE_CONFIRMATION_REQUIRED',
        suggestion: '请确认要删除该服务端实例目录（包括世界存档、配置与已安装的模组/库文件）。资源库中的共享对象不会被删除。',
      });
    }
    await this.readInstance(id);
    const dir = this.serverDir(id);
    await fsp.rm(dir, { recursive: true, force: true });
    this.logger.info(`已删除服务端实例目录：${dir}`);
    return { id };
  }

  /**
   * 写入 eula=true。必须由用户显式确认（confirmed === true）；本启动器不会静默接受 EULA。
   */
  async acceptEula(id: string, confirmation: { confirmed: boolean }): Promise<ServerDetails> {
    if (!confirmation || confirmation.confirmed !== true) {
      throw new LauncherError('需要用户显式确认 Minecraft EULA 才能同意', {
        code: 'EULA_CONFIRMATION_REQUIRED',
        suggestion: `请阅读 EULA（${EULA_URL}）后在界面中勾选“我已阅读并同意”，再点击确认按钮。`,
      });
    }
    const instance = await this.readInstance(id);
    const dir = this.serverDir(id);
    const timestamp = new Date().toISOString();
    await fsp.writeFile(path.join(dir, 'eula.txt'), eulaAcceptedContent(timestamp), 'utf8');
    const updated: ServerInstance = { ...instance, eulaAcceptedAt: timestamp };
    await atomicWriteJson(this.metaPath(id), updated);
    return this.toDetails(updated);
  }

  private assertModSupport(type: ServerType): asserts type is 'fabric' | 'forge' | 'neoforge' {
    if (!serverTypeSupportsMods(type)) {
      throw new LauncherError(`${type} 服务端不支持模组`, {
        code: 'SERVER_NO_MODS',
        suggestion:
          type === 'vanilla'
            ? '原版服务端不支持模组；如需使用模组，请创建 Fabric / Forge / NeoForge 服务端。'
            : 'Paper/Purpur 使用插件而不是模组；如需模组，请创建 Fabric / Forge / NeoForge 服务端。',
      });
    }
  }

  private inspectModBuffer(instance: ServerInstance, bytes: Buffer, filename: string): ImportInspection {
    return inspectImportBytes(bytes, filename, 'mod', {
      minecraft: instance.minecraft,
      loader: { type: instance.type as LoaderType, version: instance.loaderVersion ?? instance.build },
      environment: 'server',
    });
  }

  private async inspectModFile(instance: ServerInstance, filePath: string): Promise<{ bytes: Buffer; filename: string; inspection: ImportInspection }> {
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
    const filename = path.basename(filePath);
    return { bytes, filename, inspection: this.inspectModBuffer(instance, bytes, filename) };
  }

  private buildServerLocalRequirement(inspection: ImportInspection, filename: string): Partial<Requirement> {
    const baseName = filename.replace(/\.[^.]+$/, '') || filename;
    return {
      source: 'local',
      project: `local:${inspection.modId ?? baseName}`,
      title: inspection.name ?? filename,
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
        side: inspection.side ?? 'unknown',
        allowIncompatible: !inspection.compatible,
        reasons: inspection.reasons,
      },
    };
  }

  /** 只做本地模组的版本/加载器/适用侧检查，不写入任何内容 */
  async inspectServerMod(id: string, filePath: string): Promise<ImportInspection> {
    const instance = await this.readInstance(id);
    this.assertModSupport(instance.type);
    return (await this.inspectModFile(instance, filePath)).inspection;
  }

  /** 从本地文件导入模组到服务端；不兼容时必须显式 force=true（启动时若确实不匹配由游戏报错） */
  async importServerMod(
    id: string,
    filePath: string,
    options?: { force?: boolean } & ServerHooks,
  ): Promise<{ server: ServerDetails; inspection: ImportInspection }> {
    const instance = await this.readInstance(id);
    this.assertModSupport(instance.type);
    const { bytes, filename, inspection } = await this.inspectModFile(instance, filePath);
    if (!inspection.compatible && !options?.force) {
      throw new LauncherError(`无法导入「${filename}」：${inspection.reasons.join('；') || '文件与当前服务端不兼容'}`, {
        code: 'IMPORT_INCOMPATIBLE',
        suggestion:
          '可确认后选择“强制导入”（服务端启动时若确实不匹配将由游戏/加载器报错）；或更换匹配当前 Minecraft 版本与加载器的文件，或调整服务端版本后重试。',
        details: { reasons: inspection.reasons, inspection },
      });
    }
    await this.library.addBuffer(bytes, {
      kind: 'mod',
      name: filename,
      source: 'local',
      side: inspection.side ?? 'unknown',
      modId: inspection.modId,
      version: inspection.version,
      format: inspection.format,
    });
    await this.library.saveIndex();
    const server = await this.addServerMod(id, this.buildServerLocalRequirement(inspection, filename), options);
    return { server, inspection };
  }

  private async readLibraryMod(hash: string): Promise<{ meta: LibraryObjectMeta; bytes: Buffer; provisional: string }> {
    const index = await this.library.loadIndex();
    const clean = hash.trim().toLowerCase();
    const meta = index.objects[clean] ?? Object.values(index.objects).find((o) => o.hash.toLowerCase() === clean);
    if (!meta) {
      throw new LauncherError(`资源库中找不到对象：${hash}`, {
        code: 'LIBRARY_OBJECT_NOT_FOUND',
        suggestion: '请刷新资源库列表后重试；对象可能已被手动删除。',
      });
    }
    if (meta.kind !== 'mod') {
      throw new LauncherError(`资源库对象「${meta.name ?? meta.hash.slice(0, 12)}」不是模组（类型：${meta.kind}）`, {
        code: 'LIBRARY_KIND_MISMATCH',
        suggestion: '请选择类型为“模组”的资源库对象。',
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
    const provisional = meta.name && /\.(jar|zip)$/i.test(meta.name) ? meta.name : `${meta.hash.slice(0, 12)}.jar`;
    return { meta, bytes, provisional };
  }

  private async annotateLibraryModMeta(meta: LibraryObjectMeta, inspection: ImportInspection): Promise<boolean> {
    const patch: Partial<LibraryObjectMeta> = {};
    if (meta.side === undefined) patch.side = inspection.recognized ? inspection.side ?? 'unknown' : 'unknown';
    if (inspection.modId && meta.modId === undefined) patch.modId = inspection.modId;
    if (inspection.version && meta.version === undefined) patch.version = inspection.version;
    if (inspection.format && inspection.format !== 'unknown' && meta.format === undefined) patch.format = inspection.format;
    if (Object.keys(patch).length === 0) return false;
    await this.library.registerObject({ ...meta, ...patch });
    return true;
  }

  /** 只检查资源库中的模组对象与当前服务端的兼容性（版本/加载器/适用侧），不修改服务端 */
  async inspectServerLibraryMod(id: string, hash: string): Promise<ImportInspection> {
    const instance = await this.readInstance(id);
    this.assertModSupport(instance.type);
    const { meta, bytes, provisional } = await this.readLibraryMod(hash);
    let inspection = this.inspectModBuffer(instance, bytes, provisional);
    const filename = pickLibraryFileName(meta, inspection);
    inspection = { ...inspection, filename };
    const changed = await this.annotateLibraryModMeta(meta, inspection);
    if (changed) await this.library.saveIndex();
    return inspection;
  }

  /** 从资源库导入模组到服务端（不兼容默认拒绝，需 force=true 强制导入） */
  async importServerLibraryMod(
    id: string,
    hash: string,
    options?: { force?: boolean } & ServerHooks,
  ): Promise<{ server: ServerDetails; inspection: ImportInspection }> {
    const instance = await this.readInstance(id);
    this.assertModSupport(instance.type);
    const { meta, bytes, provisional } = await this.readLibraryMod(hash);
    let inspection = this.inspectModBuffer(instance, bytes, provisional);
    const filename = pickLibraryFileName(meta, inspection);
    inspection = { ...inspection, filename };
    await this.annotateLibraryModMeta(meta, inspection);
    if (!inspection.compatible && !options?.force) {
      await this.library.saveIndex();
      throw new LauncherError(`无法导入「${filename}」：${inspection.reasons.join('；') || '文件与当前服务端不兼容'}`, {
        code: 'IMPORT_INCOMPATIBLE',
        suggestion:
          '可确认后选择“强制导入”（服务端启动时若确实不匹配将由游戏/加载器报错）；或更换匹配当前 Minecraft 版本与加载器的文件，或调整服务端版本后重试。',
        details: { reasons: inspection.reasons, inspection },
      });
    }
    // 本地条目以 SHA1 为主键：若对象仅以其它哈希算法入库，补写一份 SHA1 对象
    if (!(await this.library.hasObject(inspection.sha1, bytes.length))) {
      await this.library.addBuffer(bytes, {
        kind: 'mod',
        name: filename,
        source: meta.source ?? 'library',
        side: inspection.side ?? 'unknown',
        modId: inspection.modId,
        version: inspection.version,
        format: inspection.format,
      });
    }
    await this.library.saveIndex();
    const server = await this.addServerMod(id, this.buildServerLocalRequirement(inspection, filename), options);
    return { server, inspection };
  }

  /** 添加模组（Modrinth / CurseForge / local）并物化到 <serverDir>/mods */
  async addServerMod(id: string, input: Partial<Requirement>, hooks?: ServerHooks): Promise<ServerDetails> {
    const instance = await this.readInstance(id);
    this.assertModSupport(instance.type);
    const resolver = this.requireResolver();
    const requirement = normalizeRequirement(input, 'mod');
    const duplicate = instance.mods.some((item) => {
      if (item.source !== requirement.source) return false;
      const a = (item.projectId ?? item.project).toLowerCase();
      const b = (requirement.projectId ?? requirement.project).toLowerCase();
      return a === b || item.project.toLowerCase() === requirement.project.toLowerCase();
    });
    if (duplicate) {
      throw new LauncherError(`「${requirement.title ?? requirement.project}」已经在服务端模组列表中`, {
        code: 'DUPLICATE_REQUIREMENT',
        suggestion: '如需更换版本，请先移除该模组再重新添加。',
      });
    }
    const newMods = [...instance.mods, requirement];
    hooks?.onProgress?.({ jobId: hooks.jobId, phase: 'mods', label: `解析服务端模组：${requirement.title ?? requirement.project}…` });
    const locked = await resolver.resolveModRequirements(newMods, 'mod', instance.minecraft, instance.type as LoaderType, {
      signal: hooks?.signal,
    });
    const prevFiles = new Set(instance.lockedMods.map((m) => path.basename(m.filename)));
    const nextFiles = new Set(locked.map((m) => path.basename(m.filename)));
    const removed = [...prevFiles].filter((file) => !nextFiles.has(file));
    const updated: ServerInstance = {
      ...instance,
      mods: newMods,
      lockedMods: locked,
      updatedAt: new Date().toISOString(),
    };
    await atomicWriteJson(this.metaPath(id), updated);
    await this.syncModFiles(this.serverDir(id), locked, hooks, removed);
    return this.toDetails(updated);
  }

  /** 移除服务端模组（按需求列表索引），并清理不再需要的模组文件 */
  async removeServerMod(id: string, index: number, hooks?: ServerHooks): Promise<ServerDetails> {
    const instance = await this.readInstance(id);
    this.assertModSupport(instance.type);
    if (index < 0 || index >= instance.mods.length) {
      throw new LauncherError('要移除的模组不存在', { code: 'REQUIREMENT_NOT_FOUND', suggestion: '请刷新服务端列表后重试。' });
    }
    const resolver = this.requireResolver();
    const newMods = instance.mods.filter((_, i) => i !== index);
    const locked =
      newMods.length > 0
        ? await resolver.resolveModRequirements(newMods, 'mod', instance.minecraft, instance.type as LoaderType, { signal: hooks?.signal })
        : [];
    const prevFiles = new Set(instance.lockedMods.map((m) => path.basename(m.filename)));
    const nextFiles = new Set(locked.map((m) => path.basename(m.filename)));
    const removed = [...prevFiles].filter((file) => !nextFiles.has(file));
    const updated: ServerInstance = {
      ...instance,
      mods: newMods,
      lockedMods: locked,
      updatedAt: new Date().toISOString(),
    };
    await atomicWriteJson(this.metaPath(id), updated);
    await this.syncModFiles(this.serverDir(id), locked, hooks, removed);
    return this.toDetails(updated);
  }

  /** 按当前模组列表重新下载/物化模组文件（例如手动删除了 mods 目录后修复） */
  async installServerMods(id: string, hooks?: ServerHooks): Promise<ServerDetails> {
    const instance = await this.readInstance(id);
    this.assertModSupport(instance.type);
    await this.syncModFiles(this.serverDir(id), instance.lockedMods, hooks);
    return this.toDetails(instance);
  }

  private async syncModFiles(dir: string, locked: LockedModFile[], hooks?: ServerHooks, removed: string[] = []): Promise<void> {
    const modsDir = path.join(dir, 'mods');
    await fsp.mkdir(modsDir, { recursive: true });
    const total = locked.length;
    let index = 0;
    for (const mod of locked) {
      index += 1;
      const filename = path.basename(mod.filename);
      if (filename !== mod.filename || filename.includes('..')) {
        throw new LauncherError(`模组文件名不安全：${mod.filename}`, { code: 'IMPORT_INVALID', suggestion: '请更换该模组来源。' });
      }
      const target = path.join(modsDir, filename);
      const hashes = { sha1: mod.sha1, sha512: mod.sha512, md5: mod.md5 };
      const primary = primaryHash(hashes);
      if (!primary) {
        throw new LauncherError(`服务端模组缺少校验哈希：${filename}`, {
          code: 'MISSING_HASH',
          suggestion: `请移除并重新添加「${mod.title ?? mod.project}」。`,
        });
      }
      if (mod.source === 'local') {
        if (!(await this.library.hasObject(primary.hash, mod.size))) {
          throw new LauncherError(`本地模组文件不在资源库中：${filename}`, {
            code: 'LOCAL_FILE_MISSING',
            suggestion: '请移除该模组后重新导入本地文件。',
          });
        }
      } else {
        const spec: EnsureObjectSpec = {
          ...hashes,
          kind: 'mod',
          name: filename,
          source: mod.source,
          url: mod.url,
          size: mod.size,
          urls: mod.url ? this.resolveUrls(mod.url) : [],
        };
        if (!mod.url) {
          throw new LauncherError(`服务端模组缺少下载地址：${filename}`, {
            code: 'MISSING_URL',
            suggestion: `请移除并重新添加「${mod.title ?? mod.project}」。`,
          });
        }
        const downloader = this.getDownloader();
        let bytes = 0;
        const bytesTotal = mod.size ?? 0;
        await downloader.downloadOne(
          {
            id: `mod:${mod.project}`,
            urls: spec.urls,
            destPath: this.library.objectPath(primary.hash),
            sha1: mod.sha1,
            sha256: undefined,
            sha512: mod.sha512,
            md5: mod.md5,
            size: mod.size,
            label: filename,
          },
          {
            signal: hooks?.signal,
            onBytes: (delta) => {
              bytes += delta;
              hooks?.onProgress?.({
                jobId: hooks.jobId,
                phase: 'mods',
                label: `下载服务端模组 ${filename}（${index}/${total}）`,
                bytesDone: bytes,
                bytesTotal: Math.max(bytesTotal, bytes),
              });
            },
          },
        );
        const stat = await this.library.statObject(primary.hash);
        await this.library.registerObject({
          hash: primary.hash,
          algo: primary.algo,
          size: stat.size,
          kind: 'mod',
          name: filename,
          source: mod.source,
          url: mod.url,
          verified: true,
        });
      }
      const casPath = this.library.objectPath(primary.hash);
      const temp = `${target}.part-${process.pid}`;
      await fsp.copyFile(casPath, temp);
      await fsp.rename(temp, target);
      hooks?.onProgress?.({
        jobId: hooks.jobId,
        phase: 'mods',
        label: `服务端模组 ${filename} 已就绪（${index}/${total}）`,
        done: index,
        total,
      });
    }
    // 只清理之前由启动器物化的、现已不再需要的模组文件，不触碰用户手动放入的其它文件
    for (const file of removed) {
      const clean = path.basename(file);
      if (!clean || clean !== file) continue;
      await fsp.rm(path.join(modsDir, clean), { force: true }).catch(() => undefined);
    }
    await this.library.saveIndex();
  }

  /** 供界面展示的服务端启动命令提示（不自动启动服务端）；默认使用实例保存的内存配置 */
  launchHint(details: ServerDetails, memoryMb?: number): string {
    const config = details.java ?? effectiveServerJavaConfig(undefined, details.javaMajor);
    const max = memoryMb !== undefined && memoryMb >= 256 ? Math.round(memoryMb) : config.maxMemoryMb;
    const min = memoryMb !== undefined ? Math.min(config.minMemoryMb, max) : config.minMemoryMb;
    const mem = `-Xms${min}M -Xmx${max}M`;
    if (details.launch.kind === 'args') {
      const argsFile = process.platform === 'win32' ? details.launch.winArgsFile : details.launch.unixArgsFile;
      return `java ${mem} @user_jvm_args.txt @${argsFile} nogui`;
    }
    return `java ${mem} -jar ${details.launch.jarFile} nogui`;
  }
}
