import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { errorMessage, LauncherError } from '../errors';
import type { ModSide } from '../profile/schema';
import {
  collectHashes,
  hashFile,
  normalizeHash,
  type Downloader,
  type DownloadTask,
  type HashAlgo,
  type HashSpec,
} from '../net/downloader';

export type ObjectKind =
  | 'client'
  | 'library'
  | 'loader_library'
  | 'asset'
  | 'asset_index'
  | 'version_json'
  | 'effective_version'
  | 'loader_profile'
  | 'log_config'
  | 'mod'
  | 'resourcepack'
  | 'server'
  | 'loader_installer'
  | 'other';

export interface LibraryObjectMeta {
  hash: string;
  algo: HashAlgo;
  size: number;
  kind: ObjectKind;
  name?: string;
  source?: string;
  url?: string;
  addedAt: string;
  /** 最近一次校验是否通过；重建索引时更新，不通过不会被自动删除 */
  verified?: boolean;
  /** 模组适用侧（仅 client / server / both / unknown）；kind === 'mod' 时有意义 */
  side?: ModSide;
  /** 模组/资源包的元数据缓存（从文件元数据或来源项目读取） */
  modId?: string;
  version?: string;
  format?: string;
}

export interface LibraryObjectExtra {
  side?: ModSide;
  modId?: string;
  version?: string;
  format?: string;
}

export interface LibraryIndex {
  formatVersion: 1;
  objects: Record<string, LibraryObjectMeta>;
}

export interface UsageEntry {
  count: number;
  profiles: { id: string; name: string }[];
}

export interface UsageInfo {
  computedAt: string;
  usage: Record<string, UsageEntry>;
}

export function algoForHash(hash: string): HashAlgo {
  switch (hash.length) {
    case 40:
      return 'sha1';
    case 64:
      return 'sha256';
    case 128:
      return 'sha512';
    case 32:
      return 'md5';
    default:
      return 'sha1';
  }
}

/** 对象在资源库中的主键：优先 SHA1，其次 SHA256，其次 MD5 */
export function primaryHash(spec: HashSpec): { hash: string; algo: HashAlgo } | null {
  const hashes = collectHashes(spec);
  if (hashes.sha1) return { hash: hashes.sha1, algo: 'sha1' };
  if (hashes.sha256) return { hash: hashes.sha256, algo: 'sha256' };
  if (hashes.sha512) return { hash: hashes.sha512, algo: 'sha512' };
  if (hashes.md5) return { hash: hashes.md5, algo: 'md5' };
  return null;
}

export interface EnsureObjectSpec extends HashSpec, LibraryObjectExtra {
  kind: ObjectKind;
  name?: string;
  source?: string;
  url?: string;
  size?: number;
  /** 候选 URL（已按镜像排好序） */
  urls: string[];
}

async function atomicWriteJson(file: string, data: unknown): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  await fsp.writeFile(temp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  try {
    await fsp.rename(temp, file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST' || code === 'EPERM' || code === 'EACCES') {
      await fsp.rm(file, { force: true });
      await fsp.rename(temp, file);
    } else {
      throw error;
    }
  }
}

/**
 * 内容寻址的资源库：所有不可变对象（游戏本体、依赖库、资源、模组、服务端等）
 * 以哈希为文件名保存在 <dataDir>/library/objects/<前两位>/<哈希>。
 * 资源库永远不会自动删除对象。
 */
export class ResourceLibrary {
  private rootDir: string;
  private objectsDirPath: string;
  private indexFilePath: string;
  private usageFilePath: string;
  private index: LibraryIndex | null = null;
  private indexDirty = false;

  constructor(
    readonly dataDir: string,
    rootDir?: string | null,
  ) {
    this.rootDir = rootDir ? path.resolve(rootDir) : path.join(dataDir, 'library');
    this.objectsDirPath = path.join(this.rootDir, 'objects');
    this.indexFilePath = path.join(this.rootDir, 'index.json');
    this.usageFilePath = path.join(this.rootDir, 'usage.json');
  }

  get root(): string {
    return this.rootDir;
  }

  get objectsDir(): string {
    return this.objectsDirPath;
  }

  get indexFile(): string {
    return this.indexFilePath;
  }

  get usageFile(): string {
    return this.usageFilePath;
  }

  /** 切换资源库根目录（null 表示默认 <dataDir>/library）并重新加载该目录下的索引 */
  async setRoot(rootDir: string | null): Promise<void> {
    this.rootDir = rootDir ? path.resolve(rootDir) : path.join(this.dataDir, 'library');
    this.objectsDirPath = path.join(this.rootDir, 'objects');
    this.indexFilePath = path.join(this.rootDir, 'index.json');
    this.usageFilePath = path.join(this.rootDir, 'usage.json');
    this.index = null;
    this.indexDirty = false;
    await this.loadIndex();
  }

  objectPath(hash: string): string {
    const clean = hash.toLowerCase();
    return path.join(this.objectsDir, clean.slice(0, 2), clean);
  }

  async loadIndex(): Promise<LibraryIndex> {
    if (this.index) return this.index;
    try {
      const raw = JSON.parse(await fsp.readFile(this.indexFile, 'utf8')) as Partial<LibraryIndex>;
      this.index = {
        formatVersion: 1,
        objects: raw && typeof raw.objects === 'object' && raw.objects ? raw.objects : {},
      };
    } catch {
      this.index = { formatVersion: 1, objects: {} };
    }
    return this.index;
  }

  async saveIndex(force = false): Promise<void> {
    if (!this.index) return;
    if (!this.indexDirty && !force) return;
    await atomicWriteJson(this.indexFile, this.index);
    this.indexDirty = false;
  }

  getMetaSync(hash: string): LibraryObjectMeta | undefined {
    return this.index?.objects[hash.toLowerCase()];
  }

  async registerObject(meta: Omit<LibraryObjectMeta, 'addedAt' | 'verified'> & { addedAt?: string; verified?: boolean }): Promise<void> {
    const index = await this.loadIndex();
    const existing = index.objects[meta.hash];
    const merged: LibraryObjectMeta = {
      ...existing,
      hash: meta.hash.toLowerCase(),
      algo: meta.algo,
      size: meta.size,
      kind: meta.kind,
      addedAt: existing?.addedAt ?? meta.addedAt ?? new Date().toISOString(),
      verified: meta.verified ?? true,
    };
    // 仅覆盖新提供的已定义字段，避免调用方未提供的可选元数据（如 side/modId/version/format）覆盖已有值
    for (const [key, value] of Object.entries(meta)) {
      if (value !== undefined && key !== 'addedAt' && key !== 'verified' && key !== 'hash') {
        (merged as unknown as Record<string, unknown>)[key] = value;
      }
    }
    index.objects[meta.hash] = merged;
    this.indexDirty = true;
  }

  async statObject(hash: string): Promise<{ exists: boolean; size: number }> {
    try {
      const stat = await fsp.stat(this.objectPath(hash));
      return { exists: stat.isFile(), size: stat.size };
    } catch {
      return { exists: false, size: 0 };
    }
  }

  async hasObject(hash: string, size?: number): Promise<boolean> {
    const s = await this.statObject(hash);
    if (!s.exists) return false;
    if (size !== undefined) return s.size === size;
    return true;
  }

  /** 为对象生成 CAS 下载任务；对象已存在时返回 null */
  async planObjectTask(spec: EnsureObjectSpec): Promise<{ task: DownloadTask | null; hash: string; algo: HashAlgo }> {
    const primary = primaryHash(spec);
    if (!primary) {
      throw new LauncherError(`无法登记资源对象：缺少哈希（${spec.name ?? spec.url}）`, {
        code: 'MISSING_HASH',
        suggestion: '该资源来源没有提供校验哈希，启动器拒绝下载无法校验的文件。',
      });
    }
    const hashes = collectHashes(spec);
    const existing = await this.statObject(primary.hash);
    if (existing.exists && (spec.size === undefined || existing.size === spec.size)) {
      return { task: null, hash: primary.hash, algo: primary.algo };
    }
    const task: DownloadTask = {
      id: spec.kind,
      urls: spec.urls,
      destPath: this.objectPath(primary.hash),
      sha1: hashes.sha1,
      sha256: hashes.sha256,
      sha512: hashes.sha512,
      md5: hashes.md5,
      size: spec.size,
      label: spec.name ?? primary.hash.slice(0, 12),
    };
    return { task, hash: primary.hash, algo: primary.algo };
  }

  async ensureObject(
    spec: EnsureObjectSpec,
    downloader: Downloader,
    hooks?: { signal?: AbortSignal; onBytes?: (delta: number) => void },
  ): Promise<'existing' | 'downloaded'> {
    const { task, hash, algo } = await this.planObjectTask(spec);
    const extras = { side: spec.side, modId: spec.modId, version: spec.version, format: spec.format };
    if (!task) {
      const meta = await this.loadIndex();
      if (!meta.objects[hash]) {
        const stat = await this.statObject(hash);
        await this.registerObject({
          hash,
          algo,
          size: stat.size,
          kind: spec.kind,
          name: spec.name,
          source: spec.source,
          url: spec.url,
          ...extras,
        });
      } else if (spec.side !== undefined || spec.modId !== undefined || spec.version !== undefined || spec.format !== undefined) {
        // 对象已存在但之前可能没有侧信息（例如早期下载）：补全元数据
        const existing = meta.objects[hash]!;
        if (
          (spec.side !== undefined && existing.side === undefined) ||
          (spec.modId !== undefined && existing.modId === undefined) ||
          (spec.version !== undefined && existing.version === undefined) ||
          (spec.format !== undefined && existing.format === undefined)
        ) {
          await this.registerObject({ ...existing, ...extras });
        }
      }
      return 'existing';
    }
    await downloader.downloadOne(task, hooks);
    const stat = await this.statObject(hash);
    await this.registerObject({
      hash,
      algo,
      size: stat.size || spec.size || 0,
      kind: spec.kind,
      name: spec.name,
      source: spec.source,
      url: spec.url,
      ...extras,
    });
    return 'downloaded';
  }

  async addBuffer(buffer: Buffer, meta: { kind: ObjectKind; name?: string; source?: string; algo?: HashAlgo } & LibraryObjectExtra): Promise<string> {
    const algo = meta.algo ?? 'sha1';
    const hash = crypto.createHash(algo).update(buffer).digest('hex');
    const dest = this.objectPath(hash);
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    if (!(await this.hasObject(hash, buffer.byteLength))) {
      const temp = `${dest}.part-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
      await fsp.writeFile(temp, buffer);
      await fsp.rename(temp, dest);
    }
    await this.registerObject({
      hash,
      algo,
      size: buffer.byteLength,
      kind: meta.kind,
      name: meta.name,
      source: meta.source,
      side: meta.side,
      modId: meta.modId,
      version: meta.version,
      format: meta.format,
    });
    return hash;
  }

  /** 以指定哈希（SHA1）写入对象；内容与哈希不一致时拒绝写入 */
  async putBufferWithHash(buffer: Buffer, sha1: string, meta: { kind: ObjectKind; name?: string; source?: string } & LibraryObjectExtra): Promise<string> {
    const actual = crypto.createHash('sha1').update(buffer).digest('hex');
    const expected = sha1.toLowerCase();
    if (actual !== expected) {
      throw new LauncherError(`写入资源库的对象哈希不一致（期望 ${expected}，实际 ${actual}）`, {
        code: 'HASH_MISMATCH',
        suggestion: '请重试；若问题持续出现，请检查磁盘或网络是否可靠。',
      });
    }
    const dest = this.objectPath(expected);
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    if (!(await this.hasObject(expected, buffer.byteLength))) {
      const temp = `${dest}.part-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
      await fsp.writeFile(temp, buffer);
      await fsp.rename(temp, dest);
    }
    await this.registerObject({
      hash: expected,
      algo: 'sha1',
      size: buffer.byteLength,
      kind: meta.kind,
      name: meta.name,
      source: meta.source,
      side: meta.side,
      modId: meta.modId,
      version: meta.version,
      format: meta.format,
    });
    return expected;
  }

  async putFile(sourcePath: string, meta: { kind: ObjectKind; name?: string; source?: string; algo?: HashAlgo } & LibraryObjectExtra): Promise<string> {
    const buffer = await fsp.readFile(sourcePath);
    return this.addBuffer(buffer, meta);
  }

  async readObjectBuffer(hash: string): Promise<Buffer> {
    return fsp.readFile(this.objectPath(hash));
  }

  async verifyObject(hash: string, algo?: HashAlgo): Promise<boolean> {
    const file = this.objectPath(hash);
    try {
      const stat = await fsp.stat(file);
      if (!stat.isFile()) return false;
      const actual = await hashFile(file, [algo ?? algoForHash(hash)]);
      return actual[algo ?? algoForHash(hash)] === hash.toLowerCase();
    } catch {
      return false;
    }
  }

  async listObjects(): Promise<LibraryObjectMeta[]> {
    const index = await this.loadIndex();
    return Object.values(index.objects).sort((a, b) => a.kind.localeCompare(b.kind) || a.hash.localeCompare(b.hash));
  }

  async loadUsage(): Promise<UsageInfo> {
    try {
      const raw = JSON.parse(await fsp.readFile(this.usageFile, 'utf8')) as UsageInfo;
      if (raw && typeof raw.usage === 'object' && raw.usage) return raw;
    } catch {
      /* ignore */
    }
    return { computedAt: new Date(0).toISOString(), usage: {} };
  }

  async saveUsage(usage: UsageInfo): Promise<void> {
    await atomicWriteJson(this.usageFile, usage);
  }

  /**
   * 重建索引：扫描 objects 目录，修复索引与展示计数。只做展示层面的修复，绝不删除任何对象文件。
   */
  async rebuildIndex(): Promise<{ scanned: number; totalBytes: number; added: number; updated: number; droppedFromIndex: number; corrupted: string[] }> {
    const previous = await this.loadIndex();
    const objects: Record<string, LibraryObjectMeta> = {};
    let scanned = 0;
    let totalBytes = 0;
    let added = 0;
    let updated = 0;
    const corrupted: string[] = [];

    const shards = await fsp.readdir(this.objectsDir, { withFileTypes: true }).catch(() => []);
    for (const shard of shards) {
      if (!shard.isDirectory()) continue;
      const shardDir = path.join(this.objectsDir, shard.name);
      const entries = await fsp.readdir(shardDir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        if (entry.name.includes('.part-')) continue;
        const hash = entry.name.toLowerCase();
        if (!/^[0-9a-f]{32,128}$/.test(hash)) continue;
        const file = path.join(shardDir, entry.name);
        let size = 0;
        try {
          size = (await fsp.stat(file)).size;
        } catch {
          continue;
        }
        scanned++;
        totalBytes += size;
        const algo = algoForHash(hash);
        const actual = await hashFile(file, [algo]).catch(() => ({}) as Partial<Record<HashAlgo, string>>);
        const verified = actual[algo] === hash;
        if (!verified) corrupted.push(hash);
        const old = previous.objects[hash];
        if (old) {
          objects[hash] = { ...old, size, algo, verified };
          updated++;
        } else {
          objects[hash] = {
            hash,
            algo,
            size,
            kind: 'other',
            addedAt: new Date().toISOString(),
            verified,
          };
          added++;
        }
      }
    }
    const onDisk = new Set(Object.keys(objects));
    const droppedFromIndex = Object.keys(previous.objects).filter((h) => !onDisk.has(h)).length;
    this.index = { formatVersion: 1, objects };
    this.indexDirty = true;
    await this.saveIndex(true);
    return { scanned, totalBytes, added, updated, droppedFromIndex, corrupted };
  }
}

export { atomicWriteJson };

/** 读取资源库中对象的文本内容（容错：对象缺失时返回 null） */
export async function tryReadObjectText(library: ResourceLibrary, hash: string): Promise<string | null> {
  try {
    return await fsp.readFile(library.objectPath(hash), 'utf8');
  } catch {
    return null;
  }
}

export function describeFsError(error: unknown): string {
  return errorMessage(error);
}

export { fs, normalizeHash };
