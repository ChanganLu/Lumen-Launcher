import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

export interface LevelDatInfo {
  seed: string | null;
  levelName?: string;
  versionName?: string;
}

type NbtCompound = Record<string, unknown>;

const MAX_DEPTH = 256;
const MAX_LIST_LENGTH = 2_000_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Uint8Array);
}

function ensureBounds(buffer: Buffer, offset: number, length: number): void {
  if (length < 0 || offset < 0 || offset + length > buffer.length) {
    throw new Error('NBT 数据越界');
  }
}

function readString(buffer: Buffer, offset: number): { value: string; offset: number } {
  ensureBounds(buffer, offset, 2);
  const length = buffer.readUInt16BE(offset);
  ensureBounds(buffer, offset + 2, length);
  const value = buffer.toString('utf8', offset + 2, offset + 2 + length);
  return { value, offset: offset + 2 + length };
}

function readPayload(buffer: Buffer, offset: number, type: number, depth: number): { value: unknown; offset: number } {
  if (depth > MAX_DEPTH) throw new Error('NBT 嵌套过深');
  switch (type) {
    case 1: // TAG_Byte
      ensureBounds(buffer, offset, 1);
      return { value: buffer.readInt8(offset), offset: offset + 1 };
    case 2: // TAG_Short
      ensureBounds(buffer, offset, 2);
      return { value: buffer.readInt16BE(offset), offset: offset + 2 };
    case 3: // TAG_Int
      ensureBounds(buffer, offset, 4);
      return { value: buffer.readInt32BE(offset), offset: offset + 4 };
    case 4: // TAG_Long
      ensureBounds(buffer, offset, 8);
      return { value: buffer.readBigInt64BE(offset), offset: offset + 8 };
    case 5: // TAG_Float
      ensureBounds(buffer, offset, 4);
      return { value: buffer.readFloatBE(offset), offset: offset + 4 };
    case 6: // TAG_Double
      ensureBounds(buffer, offset, 8);
      return { value: buffer.readDoubleBE(offset), offset: offset + 8 };
    case 7: {
      // TAG_Byte_Array
      ensureBounds(buffer, offset, 4);
      const length = buffer.readInt32BE(offset);
      ensureBounds(buffer, offset + 4, length);
      return { value: undefined, offset: offset + 4 + length };
    }
    case 8: {
      // TAG_String
      const read = readString(buffer, offset);
      return { value: read.value, offset: read.offset };
    }
    case 9: {
      // TAG_List
      ensureBounds(buffer, offset, 5);
      const elementType = buffer.readUInt8(offset);
      const length = buffer.readInt32BE(offset + 1);
      if (length < 0 || length > MAX_LIST_LENGTH) throw new Error('NBT 列表长度非法');
      let cursor = offset + 5;
      const list: unknown[] = [];
      for (let i = 0; i < length; i += 1) {
        const item = readPayload(buffer, cursor, elementType, depth + 1);
        list.push(item.value);
        cursor = item.offset;
      }
      return { value: list, offset: cursor };
    }
    case 10: {
      // TAG_Compound
      let cursor = offset;
      const obj: NbtCompound = Object.create(null) as NbtCompound;
      for (;;) {
        ensureBounds(buffer, cursor, 1);
        const entryType = buffer.readUInt8(cursor);
        cursor += 1;
        if (entryType === 0) break;
        const nameRead = readString(buffer, cursor);
        cursor = nameRead.offset;
        const payload = readPayload(buffer, cursor, entryType, depth + 1);
        if (nameRead.value !== '__proto__' && nameRead.value !== 'constructor' && nameRead.value !== 'prototype') {
          obj[nameRead.value] = payload.value;
        }
        cursor = payload.offset;
      }
      return { value: obj, offset: cursor };
    }
    case 11: {
      // TAG_Int_Array
      ensureBounds(buffer, offset, 4);
      const length = buffer.readInt32BE(offset);
      ensureBounds(buffer, offset + 4, length * 4);
      return { value: undefined, offset: offset + 4 + length * 4 };
    }
    case 12: {
      // TAG_Long_Array
      ensureBounds(buffer, offset, 4);
      const length = buffer.readInt32BE(offset);
      ensureBounds(buffer, offset + 4, length * 8);
      return { value: undefined, offset: offset + 4 + length * 8 };
    }
    default:
      throw new Error(`未知的 NBT 标签类型：${type}`);
  }
}

/** 解析 NBT 根复合标签（输入为已解压的 NBT 数据）；失败返回 null */
export function parseNbtRoot(buffer: Buffer): NbtCompound | null {
  try {
    ensureBounds(buffer, 0, 3);
    const rootType = buffer.readUInt8(0);
    if (rootType !== 10) return null;
    const nameRead = readString(buffer, 1);
    const payload = readPayload(buffer, nameRead.offset, 10, 0);
    return payload.value as NbtCompound;
  } catch {
    return null;
  }
}

function seedToString(value: unknown): string | null {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number' && Number.isFinite(value)) return String(Math.trunc(value));
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  return null;
}

/** 从 level.dat 的（gzip 或原始）NBT 内容中提取世界种子、世界名与版本名 */
export function parseLevelDat(buffer: Buffer): LevelDatInfo {
  let raw = buffer;
  try {
    raw = zlib.gunzipSync(buffer);
  } catch {
    // 可能未压缩（少数工具/测试数据），继续按原始 NBT 解析
  }
  const root = parseNbtRoot(raw);
  if (!root) return { seed: null };
  const data = isRecord(root.Data) ? root.Data : root;
  const worldGen = isRecord(data.WorldGenSettings) ? data.WorldGenSettings : undefined;
  const seedRaw =
    data.Seed ??
    data.seed ??
    (worldGen ? (worldGen.seed ?? (worldGen as NbtCompound).Seed) : undefined);
  const seed = seedToString(seedRaw);
  const info: LevelDatInfo = { seed };
  if (typeof data.LevelName === 'string' && data.LevelName) info.levelName = data.LevelName;
  if (isRecord(data.Version) && typeof data.Version.Name === 'string') info.versionName = data.Version.Name;
  return info;
}

/** 读取世界目录下 level.dat 的元数据（种子等）；读取/解析失败时 seed 为 null */
export async function readLevelDatInfo(worldDir: string): Promise<LevelDatInfo> {
  try {
    const buffer = await fsp.readFile(path.join(worldDir, 'level.dat'));
    return parseLevelDat(buffer);
  } catch {
    return { seed: null };
  }
}
