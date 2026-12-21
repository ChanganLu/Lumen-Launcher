import type { AssetIndex } from '../mojang/versionJson';
import type { HashSpec } from '../net/downloader';
import type { Profile, ProfileLock } from '../profile/schema';
import { primaryHash, type ResourceLibrary, type UsageInfo } from './resourceLibrary';

export function collectLockHashes(lock: ProfileLock, assetHashes: string[]): Set<string> {
  const hashes = new Set<string>();
  const add = (spec: HashSpec) => {
    const primary = primaryHash(spec);
    if (primary) hashes.add(primary.hash);
  };
  add({ sha1: lock.minecraft.versionJsonSha1 });
  add({ sha1: lock.minecraft.assetIndex.sha1 });
  add(lock.minecraft.client);
  for (const lib of lock.libraries) add(lib);
  for (const lib of lock.natives) add(lib);
  if (lock.logging) add({ sha1: lock.logging.sha1 });
  for (const mod of lock.mods) add(mod);
  for (const pack of lock.resourcepacks) add(pack);
  if (lock.loader.profileSha1) hashes.add(lock.loader.profileSha1.toLowerCase());
  if (lock.loader.effectiveVersionJsonSha1) hashes.add(lock.loader.effectiveVersionJsonSha1.toLowerCase());
  for (const hash of assetHashes) hashes.add(hash.toLowerCase());
  return hashes;
}

/** 从资源库中的资源索引对象读取该 Profile 引用的全部资源哈希 */
export async function collectAssetHashesForLock(lock: ProfileLock, library: ResourceLibrary): Promise<string[]> {
  try {
    const buffer = await library.readObjectBuffer(lock.minecraft.assetIndex.sha1);
    const index = JSON.parse(buffer.toString('utf8')) as AssetIndex;
    if (!index || typeof index.objects !== 'object' || !index.objects) return [];
    return [...new Set(Object.values(index.objects).map((o) => o.hash.toLowerCase()))];
  } catch {
    return [];
  }
}

export interface UsageComputation {
  info: UsageInfo;
  /** 资源索引缺失等导致资源计数不完整的 Profile */
  incomplete: string[];
}

/**
 * 重新扫描全部 Profile 的锁文件，计算每个资源对象被多少个 Profile 使用。
 * 仅用于展示；不会删除任何资源，也不会据此回收磁盘。
 */
export async function recomputeUsage(profiles: Profile[], library: ResourceLibrary, persist = true): Promise<UsageComputation> {
  const map = new Map<string, { id: string; name: string }[]>();
  const incomplete: string[] = [];
  for (const profile of profiles) {
    if (!profile.locked) continue;
    const assetHashes = await collectAssetHashesForLock(profile.locked, library);
    if (assetHashes.length === 0) incomplete.push(profile.id);
    for (const hash of collectLockHashes(profile.locked, assetHashes)) {
      let list = map.get(hash);
      if (!list) {
        list = [];
        map.set(hash, list);
      }
      if (!list.some((p) => p.id === profile.id)) list.push({ id: profile.id, name: profile.name });
    }
  }
  const usage: UsageInfo['usage'] = {};
  for (const [hash, list] of map) {
    usage[hash] = { count: list.length, profiles: list };
  }
  const info: UsageInfo = { computedAt: new Date().toISOString(), usage };
  if (persist) await library.saveUsage(info);
  return { info, incomplete };
}
