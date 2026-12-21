import fsp from 'node:fs/promises';
import path from 'node:path';
import { errorMessage, LauncherError } from '../errors';
import type { JobProgress } from '../library/installer';
import { atomicWriteJson, primaryHash, type ResourceLibrary } from '../library/resourceLibrary';
import { silentLogger, type Logger } from '../logger';
import { collectHashes, type Downloader } from '../net/downloader';
import { slugifyProfileId } from '../profile/schema';
import type { ServerBuildSummary, ServerProviders, ServerType } from './providers';

export interface ServerJarInfo {
  filename: string;
  url: string;
  size?: number;
  sha1?: string;
  sha256?: string;
  md5?: string;
}

export interface ServerInstance {
  formatVersion: 1;
  id: string;
  name: string;
  type: ServerType;
  minecraft: string;
  build: string;
  javaMajor?: number;
  jar: ServerJarInfo;
  hashes: { primary: string; algo: string };
  eulaAcceptedAt: string | null;
  createdAt: string;
}

export type EulaState = 'accepted' | 'declined' | 'missing';

export interface ServerDetails extends ServerInstance {
  dir: string;
  jarPath: string;
  propertiesPath: string;
  eulaPath: string;
  eulaState: EulaState;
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

/**
 * 服务端实例管理：实例目录位于 <dataDir>/servers/<id>，与客户端实例（instances/）严格分离。
 * 下载后校验哈希，生成 server.properties 与 eula.txt 模板；eula=true 只能由用户显式确认后写入。
 */
export class ServerManager {
  private readonly dataDir: string;
  private readonly library: ResourceLibrary;
  private readonly providers: ServerProviders;
  private readonly getDownloader: () => Downloader;
  private readonly resolveUrls: (url: string) => string[];
  private readonly logger: Logger;

  constructor(options: ServerManagerOptions) {
    this.dataDir = options.dataDir;
    this.library = options.library;
    this.providers = options.providers;
    this.getDownloader = options.getDownloader;
    this.resolveUrls = options.resolveUrls;
    this.logger = options.logger ?? silentLogger;
  }

  get serversRoot(): string {
    return path.join(this.dataDir, 'servers');
  }

  listVersions(type: ServerType): Promise<string[]> {
    return this.providers.listVersions(type);
  }

  listBuilds(type: ServerType, minecraft: string): Promise<ServerBuildSummary[]> {
    return this.providers.listBuilds(type, minecraft);
  }

  private serverDir(id: string): string {
    return path.join(this.serversRoot, id);
  }

  private async readInstance(id: string): Promise<ServerInstance> {
    const metaPath = path.join(this.serverDir(id), 'server.json');
    try {
      const raw = JSON.parse(await fsp.readFile(metaPath, 'utf8')) as ServerInstance;
      if (!raw || raw.id !== id) throw new Error('元数据不匹配');
      return raw;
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
    let eulaContent: string | null = null;
    try {
      eulaContent = await fsp.readFile(eulaPath, 'utf8');
    } catch {
      eulaContent = null;
    }
    return {
      ...instance,
      dir,
      jarPath: path.join(dir, instance.jar.filename),
      propertiesPath: path.join(dir, 'server.properties'),
      eulaPath,
      eulaState: parseEulaState(eulaContent),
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

    const id = await this.allocateId(name);
    const dir = this.serverDir(id);
    await fsp.mkdir(dir, { recursive: true });
    // 严格分离：服务端目录只放服务端文件，使用真实副本
    const jarPath = path.join(dir, download.filename);
    const temp = `${jarPath}.part-${process.pid}`;
    await fsp.copyFile(casPath, temp);
    await fsp.rename(temp, jarPath);

    const propertiesPath = path.join(dir, 'server.properties');
    const eulaPath = path.join(dir, 'eula.txt');
    try {
      await fsp.access(propertiesPath);
    } catch {
      await fsp.writeFile(propertiesPath, SERVER_PROPERTIES_TEMPLATE, 'utf8');
    }
    await fsp.writeFile(eulaPath, EULA_TEMPLATE, 'utf8');

    const instance: ServerInstance = {
      formatVersion: 1,
      id,
      name,
      type: input.type,
      minecraft,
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
      eulaAcceptedAt: null,
      createdAt: new Date().toISOString(),
    };
    await atomicWriteJson(path.join(dir, 'server.json'), instance);
    await this.library.saveIndex();
    hooks?.onProgress?.({
      jobId: hooks.jobId,
      phase: 'done',
      label: `服务端「${name}」已创建：${download.filename}，已生成 server.properties 与 eula.txt 模板（未同意 EULA）`,
      done: 1,
      total: 1,
    });
    return this.toDetails(instance);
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
    await atomicWriteJson(path.join(dir, 'server.json'), updated);
    return this.toDetails(updated);
  }

  /** 供界面展示的服务端启动命令提示（不自动启动服务端） */
  launchHint(details: ServerDetails, memoryMb = 2048): string {
    return `java -Xms${Math.min(512, memoryMb)}M -Xmx${memoryMb}M -jar ${details.jar.filename} nogui`;
  }
}
