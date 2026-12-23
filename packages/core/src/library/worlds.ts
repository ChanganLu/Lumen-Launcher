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

  async remove(id: string): Promise<WorldRecord | null> {
    const index = await this.load();
    const found = index.worlds.find((w) => w.id === id) ?? null;
    if (!found) return null;
    index.worlds = index.worlds.filter((w) => w.id !== id);
    await this.save(index);
    return found;
  }
}
