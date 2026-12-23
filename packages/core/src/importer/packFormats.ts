import bundled from './data/pack-formats.json';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { silentLogger, type Logger } from '../logger';
import type { HttpClient } from '../net/http';

/**
 * 资源包格式版本（pack_format）映射：Minecraft 版本 → 该版本认可的资源包格式号。
 * 内置表来自 misode/mcmeta 数据快照（离线可用）；遇到表中没有的新版本时会尝试联网刷新并缓存。
 */
const BUNDLED: Record<string, number> = bundled as Record<string, number>;

const REMOTE_SOURCES = [
  'https://cdn.jsdelivr.net/gh/misode/mcmeta@summary/versions/data.min.json',
  'https://raw.githubusercontent.com/misode/mcmeta/refs/heads/summary/versions/data.min.json',
];

interface PackFormatCache {
  fetchedAt: string;
  versions: Record<string, number>;
}

export function getBundledPackFormat(minecraft: string): number | undefined {
  return BUNDLED[minecraft];
}

function cachePath(dataDir: string): string {
  return path.join(dataDir, 'meta', 'pack_formats.json');
}

async function readCache(dataDir: string): Promise<Record<string, number>> {
  try {
    const raw = JSON.parse(await fsp.readFile(cachePath(dataDir), 'utf8')) as Partial<PackFormatCache>;
    if (raw && typeof raw.versions === 'object' && raw.versions) return raw.versions;
  } catch {
    /* ignore */
  }
  return {};
}

/** 读取资源包格式表（内置 + 本地缓存）；当目标版本不在表中且允许联网时尝试刷新远程数据 */
export async function loadPackFormatTable(
  dataDir: string,
  minecraft: string | undefined,
  http: HttpClient | undefined,
  logger: Logger = silentLogger,
): Promise<Record<string, number>> {
  const merged: Record<string, number> = { ...BUNDLED, ...(await readCache(dataDir)) };
  if (minecraft && merged[minecraft] === undefined && http) {
    for (const source of REMOTE_SOURCES) {
      try {
        const raw = await http.getJson<{ id?: string; resource_pack_version?: number }[]>(source, { noMirror: true, timeoutMs: 15_000, retries: 0 });
        if (!Array.isArray(raw)) continue;
        const versions: Record<string, number> = {};
        for (const item of raw) {
          if (typeof item?.id === 'string' && typeof item?.resource_pack_version === 'number') {
            versions[item.id] = item.resource_pack_version;
          }
        }
        if (Object.keys(versions).length === 0) continue;
        await fsp.mkdir(path.dirname(cachePath(dataDir)), { recursive: true });
        await fsp.writeFile(cachePath(dataDir), JSON.stringify({ fetchedAt: new Date().toISOString(), versions } satisfies PackFormatCache), 'utf8');
        Object.assign(merged, versions);
        logger.info(`已刷新资源包格式表（${Object.keys(versions).length} 个版本）：${source}`);
        break;
      } catch (error) {
        logger.warn(`刷新资源包格式表失败（${source}）：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  return merged;
}
