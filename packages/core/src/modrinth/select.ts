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

export type GameVersionMatch = 'exact' | 'major' | 'none';

/**
 * 取 Minecraft 版本的大版本族：取前两段数字（26.4.1 → 26.4；1.21.11 → 1.21；1.20.1 → 1.20）。
 * 用于“大版本匹配”：例如模组声明支持 26.4 时，视为匹配 26.4.1（同 26.4 大版本族）。
 */
export function majorVersionFamily(mcVersion: string): string {
  const trimmed = (mcVersion ?? '').trim();
  const nums = trimmed.match(/\d+/g) ?? [];
  if (nums.length >= 2) return `${nums[0]}.${nums[1]}`;
  if (nums.length === 1) return nums[0]!;
  return trimmed.toLowerCase();
}

/** 版本声明的游戏版本列表与目标 MC 版本的匹配级别：精确 → 大版本族 → 不匹配 */
export function gameVersionMatch(versionList: readonly string[] | undefined | null, mcVersion: string): GameVersionMatch {
  const list = versionList ?? [];
  if (list.length === 0) return 'none';
  if (list.includes(mcVersion)) return 'exact';
  const family = majorVersionFamily(mcVersion);
  if (list.some((v) => majorVersionFamily(v) === family)) return 'major';
  return 'none';
}

/** 判断某个版本与当前 Profile 的游戏版本/加载器匹配情况（大版本匹配 + 加载器必须匹配） */
export function versionProfileMatch(
  version: Pick<ModrinthVersion, 'game_versions' | 'loaders'>,
  options: VersionFilterOptions,
): { game: GameVersionMatch; loader: boolean; matches: boolean } {
  const game = gameVersionMatch(version.game_versions, options.mcVersion);
  let loader = true;
  if ((options.projectKind ?? 'mod') === 'mod') {
    loader = Boolean(options.loader && version.loaders?.includes(options.loader));
  }
  return { game, loader, matches: loader && game !== 'none' };
}

/** 按 MC 版本（精确或同大版本族）与加载器筛选（资源包不按加载器筛选） */
export function filterVersionsForProfile(versions: ModrinthVersion[], options: VersionFilterOptions): ModrinthVersion[] {
  return versions.filter((version) => versionProfileMatch(version, options).matches);
}

export function sortVersionsNewestFirst(versions: ModrinthVersion[]): ModrinthVersion[] {
  return [...versions].sort((a, b) => Date.parse(b.date_published) - Date.parse(a.date_published));
}

/**
 * 自动选择：在匹配当前 MC 版本（精确优先，其次同大版本族）与加载器、且满足通道要求的版本中，
 * 选择发布日期最新的一个。默认通道 release 只会选择 release 版本。
 */
export function selectVersionForProfile(
  versions: ModrinthVersion[],
  options: VersionFilterOptions & { channel: StabilityChannel },
): ModrinthVersion | null {
  const minRank = channelRank(options.channel);
  const allowed = versions
    .map((version) => ({ version, match: versionProfileMatch(version, options) }))
    .filter(({ version, match }) => match.matches && stabilityRank(version.version_type) >= minRank)
    .map(({ version }) => version);
  if (allowed.length === 0) return null;
  const sorted = sortVersionsNewestFirst(allowed);
  const exact = sorted.filter((v) => gameVersionMatch(v.game_versions, options.mcVersion) === 'exact');
  return (exact[0] ?? sorted[0])!;
}

export function pickPrimaryFile(version: ModrinthVersion): ModrinthVersion['files'][number] | null {
  if (!version.files || version.files.length === 0) return null;
  return version.files.find((f) => f.primary) ?? version.files[0]!;
}
