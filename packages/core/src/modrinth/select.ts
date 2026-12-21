import type { ModrinthVersion } from './client';

export type StabilityChannel = 'release' | 'beta' | 'alpha';
export type ProjectKind = 'mod' | 'resourcepack';

export function stabilityRank(type: string | undefined): number {
  switch (type) {
    case 'release':
      return 3;
    case 'beta':
      return 2;
    case 'alpha':
      return 1;
    default:
      return 0;
  }
}

export function channelRank(channel: StabilityChannel): number {
  return stabilityRank(channel);
}

export interface VersionFilterOptions {
  mcVersion: string;
  /** Modrinth 加载器名：fabric / forge / neoforge / quilt；资源包不需要 */
  loader?: string;
  projectKind?: ProjectKind;
}

/** 仅按 MC 版本与加载器筛选（资源包不按加载器筛选） */
export function filterVersionsForProfile(versions: ModrinthVersion[], options: VersionFilterOptions): ModrinthVersion[] {
  return versions.filter((version) => {
    if (!version.game_versions?.includes(options.mcVersion)) return false;
    if ((options.projectKind ?? 'mod') === 'mod') {
      if (!options.loader) return false;
      if (!version.loaders?.includes(options.loader)) return false;
    }
    return true;
  });
}

export function sortVersionsNewestFirst(versions: ModrinthVersion[]): ModrinthVersion[] {
  return [...versions].sort((a, b) => Date.parse(b.date_published) - Date.parse(a.date_published));
}

/**
 * 自动选择：在匹配当前 MC 版本与加载器、且满足通道要求的版本中，选择发布日期最新的一个。
 * 默认通道 release 只会选择 release 版本。
 */
export function selectVersionForProfile(
  versions: ModrinthVersion[],
  options: VersionFilterOptions & { channel: StabilityChannel },
): ModrinthVersion | null {
  const minRank = channelRank(options.channel);
  const allowed = filterVersionsForProfile(versions, options).filter((v) => stabilityRank(v.version_type) >= minRank);
  if (allowed.length === 0) return null;
  return sortVersionsNewestFirst(allowed)[0]!;
}

export function pickPrimaryFile(version: ModrinthVersion): ModrinthVersion['files'][number] | null {
  if (!version.files || version.files.length === 0) return null;
  return version.files.find((f) => f.primary) ?? version.files[0]!;
}
