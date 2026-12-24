import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { LauncherError } from '../errors';
import type { JobProgress } from './installer';
import { atomicWriteJson } from './resourceLibrary';

export type WorldSourceKind = 'profile' | 'server';

/**
 * 世界记录：资源库不为世界文件做内容寻址/复制，只记录来源路径（懒引用）。
 * 导入时由目标（Profile 或服务端）解析来源并主动复制整个世界文件夹。
 */
export interface WorldRecord {
  formatVersion: 1;
  id: string;
  name: string;
  sourceKind: WorldSourceKind;
  sourceId: string;
  /** 扫描时的来源显示名（来源被删除后仍可展示） */
  sourceName?: string;
  /** 相对来源根目录的 POSIX 路径：Profile 为 saves/<folderName>；服务端为 <levelName> */
  relativePath: string;
  folderName: string;
  mcVersion?: string;
  loaderType?: string;
  /** 从 level.dat 读取的世界种子（字符串形式，支持 64 位整数；无法读取时为 null） */
  seed?: string | null;
  /** 用户手动输入的种子（优先于自动读取的 seed；64 位整数字符串） */
  manualSeed?: string;
  scannedAt: string;
  /** 最近一次扫描/解析时的绝对路径（仅用于展示与排查；导入时按来源动态解析） */
  lastPath?: string;
}

export interface WorldsIndex {
  formatVersion: 1;
  worlds: WorldRecord[];
}

export interface WorldView extends WorldRecord {
  /** 按当前来源（配置实例目录 / 服务端目录）重新解析出的世界路径；来源不存在时为 null */
  resolvedPath: string | null;
  sourceAvailable: boolean;
  /** 来源存在且世界目录包含 level.dat */
  available: boolean;
  sourceLabel: string;
  /** 来源配置的游戏或来源服务端当前是否正在运行 */
  sourceRunning: boolean;
  /** 生效的种子：manualSeed 优先，否则为自动读取的 level.dat 种子（record.seed 缺失时即时读取） */
  seed?: string | null;
}

export interface WorldImportOptions {
  /** Profile 导入时的目标文件夹名（默认世界名） */
  targetName?: string;
  overwrite?: boolean;
  signal?: AbortSignal;
  jobId?: string;
  onProgress?: (progress: JobProgress) => void;
}

export interface WorldImportResult {
  worldId: string;
  worldName: string;
  sourcePath: string;
  targetPath: string;
  files: number;
  bytes: number;
  links: number;
}

export function worldRecordId(sourceKind: WorldSourceKind, sourceId: string, relativePath: string): string {
  const hash = crypto.createHash('sha1').update(`${sourceKind}:${sourceId}:${relativePath}`).digest('hex');
  return `w_${hash.slice(0, 12)}`;
}

/** 清洗世界文件夹名（禁止路径分隔符、..、Windows 非法字符） */
export function sanitizeWorldFolderName(name: string): string {
  const cleaned = (name ?? '')
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '')
    .replace(/^\.+$/, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new LauncherError(`世界名称无效：「${name}」`, {
      code: 'WORLD_NAME_INVALID',
      suggestion: '请输入不含路径分隔符与非法字符的世界文件夹名（例如 MyWorld）。',
    });
  }
  return cleaned.slice(0, 80);
}

export async function worldDirHasLevelDat(dir: string): Promise<boolean> {
  try {
    const stat = await fsp.stat(path.join(dir, 'level.dat'));
    return stat.isFile();
  } catch {
    return false;
  }
}

/** 规范化并校验用户手动输入的种子（Minecraft 世界种子为 64 位有符号整数；也允许带 + 号） */
export function normalizeManualSeed(input: string): string {
  const trimmed = (input ?? '').trim();
  if (!trimmed) {
    throw new LauncherError('种子不能为空', {
      code: 'WORLD_SEED_INVALID',
      suggestion: '请输入世界种子（64 位整数，可带负号，例如 -648181671033107903）；若想恢复自动读取请使用“清除手动种子”。',
    });
  }
  if (!/^[+-]?\d{1,20}$/.test(trimmed)) {
    throw new LauncherError(`种子格式无效：「${trimmed}」`, {
      code: 'WORLD_SEED_INVALID',
      suggestion: '世界种子应为 64 位整数（可带负号，例如 -648181671033107903）。文本种子请先在游戏中或在线工具中转换为数字种子。',
    });
  }
  let value: bigint;
  try {
    value = BigInt(trimmed);
  } catch {
    throw new LauncherError(`种子格式无效：「${trimmed}」`, {
      code: 'WORLD_SEED_INVALID',
      suggestion: '世界种子应为 64 位整数（可带负号）。',
    });
  }
  const min = -(2n ** 63n);
  const max = 2n ** 63n - 1n;
  if (value < min || value > max) {
    throw new LauncherError(`种子超出 64 位有符号整数范围：「${trimmed}」`, {
      code: 'WORLD_SEED_INVALID',
      suggestion: '请输入 -9223372036854775808 到 9223372036854775807 之间的整数种子。',
    });
  }
  return value.toString();
}

/** 世界引用存储：<libraryRoot>/worlds.json（随资源库目录移动，不保存世界文件本体） */
export class WorldStore {
  constructor(private readonly libraryRoot: () => string) {}

  get file(): string {
    return path.join(this.libraryRoot(), 'worlds.json');
  }

  async load(): Promise<WorldsIndex> {
    try {
      const raw = JSON.parse(await fsp.readFile(this.file, 'utf8')) as Partial<WorldsIndex>;
      const worlds = Array.isArray(raw?.worlds)
        ? raw.worlds
            .filter((w): w is WorldRecord => Boolean(w && typeof w === 'object' && typeof (w as WorldRecord).id === 'string' && typeof (w as WorldRecord).sourceId === 'string'))
            .map((w) => ({ ...w, formatVersion: 1 as const }))
        : [];
      return { formatVersion: 1, worlds };
    } catch {
      return { formatVersion: 1, worlds: [] };
    }
  }

  async save(index: WorldsIndex): Promise<void> {
    await atomicWriteJson(this.file, { formatVersion: 1, worlds: index.worlds });
  }

  async upsert(records: WorldRecord[]): Promise<{ added: number; updated: number }> {
    const index = await this.load();
    const byId = new Map(index.worlds.map((w) => [w.id, w]));
    let added = 0;
    let updated = 0;
    for (const record of records) {
      const existing = byId.get(record.id);
      if (existing) {
        byId.set(record.id, { ...existing, ...record, name: existing.name || record.name });
        updated++;
      } else {
        byId.set(record.id, record);
        added++;
      }
    }
    index.worlds = [...byId.values()].sort((a, b) => a.sourceKind.localeCompare(b.sourceKind) || a.sourceId.localeCompare(b.sourceId) || a.relativePath.localeCompare(b.relativePath));
    await this.save(index);
    return { added, updated };
  }

  /** 设置/清除（传 null）世界记录的手动种子；返回更新后的记录 */
  async setManualSeed(id: string, manualSeed: string | null): Promise<WorldRecord | null> {
    const index = await this.load();
    const found = index.worlds.find((w) => w.id === id);
    if (!found) return null;
    if (manualSeed === null) {
      delete found.manualSeed;
    } else {
      found.manualSeed = manualSeed;
    }
    await this.save(index);
    return found;
  }

  async remove(id: string): Promise<WorldRecord | null> {
    const index = await this.load();
    const found = index.worlds.find((w) => w.id === id) ?? null;
    if (!found) return null;
    index.worlds = index.worlds.filter((w) => w.id !== id);
    await this.save(index);
    return found;
  }
}

export interface WorldBackupRecord {
  formatVersion: 1;
  id: string;
  /** 世界名（备份时的世界文件夹名/记录名） */
  name: string;
  sourceKind: WorldSourceKind;
  sourceId: string;
  sourceName?: string;
  /** 来源在资源库世界记录中的 id（如有） */
  worldId?: string;
  /** 备份时来源世界的绝对路径（仅记录） */
  sourcePath: string;
  /** 备份目录中的相对子路径（固定为 world） */
  backupSubPath: string;
  createdAt: string;
  /** 世界种子（字符串形式；优先级：来源世界手动种子 → 备份 level.dat 读取；无法读取为 null） */
  seed?: string | null;
  /** 该种子是否来自用户手动输入（而非从 level.dat 读取） */
  seedManual?: boolean;
  /** 备份体积（字节，由复制过程累计）与文件数 */
  sizeBytes: number;
  files: number;
  mcVersion?: string;
  loaderType?: string;
  /** 来源正在运行且用户明确选择强制备份 */
  forcedWhileRunning?: boolean;
}

export interface WorldBackupsIndex {
  formatVersion: 1;
  backups: WorldBackupRecord[];
}

/** 世界备份视图：备份实际位于 <libraryRoot>/world-backups/<id>/world（由资源库保存副本） */
export interface WorldBackupView extends WorldBackupRecord {
  backupPath: string;
  available: boolean;
}

export const WORLD_BACKUPS_DIR = 'world-backups';

export function generateWorldBackupId(): string {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  return `wb_${stamp}_${crypto.randomBytes(2).toString('hex')}`;
}

export class WorldBackupStore {
  constructor(private readonly libraryRoot: () => string) {}

  get root(): string {
    return path.join(this.libraryRoot(), WORLD_BACKUPS_DIR);
  }

  get indexFile(): string {
    return path.join(this.root, 'index.json');
  }

  backupDir(id: string): string {
    return path.join(this.root, id);
  }

  backupWorldDir(id: string): string {
    return path.join(this.root, id, 'world');
  }

  async load(): Promise<WorldBackupsIndex> {
    try {
      const raw = JSON.parse(await fsp.readFile(this.indexFile, 'utf8')) as Partial<WorldBackupsIndex>;
      const backups = Array.isArray(raw?.backups)
        ? raw.backups
            .filter((b): b is WorldBackupRecord => Boolean(b && typeof b === 'object' && typeof (b as WorldBackupRecord).id === 'string'))
            .map((b) => ({ ...b, formatVersion: 1 as const, backupSubPath: b.backupSubPath || 'world' }))
        : [];
      return { formatVersion: 1, backups };
    } catch {
      return { formatVersion: 1, backups: [] };
    }
  }

  async save(index: WorldBackupsIndex): Promise<void> {
    await atomicWriteJson(this.indexFile, { formatVersion: 1, backups: index.backups });
  }

  async add(record: WorldBackupRecord): Promise<void> {
    const index = await this.load();
    index.backups = [record, ...index.backups.filter((b) => b.id !== record.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    await this.save(index);
  }

  async remove(id: string): Promise<WorldBackupRecord | null> {
    const index = await this.load();
    const found = index.backups.find((b) => b.id === id) ?? null;
    if (!found) return null;
    index.backups = index.backups.filter((b) => b.id !== id);
    await this.save(index);
    return found;
  }
}
