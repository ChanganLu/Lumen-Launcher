import { describe, expect, it } from 'vitest';
import {
  filterVersionsForProfile,
  gameVersionMatch,
  majorVersionFamily,
  pickPrimaryFile,
  selectVersionForProfile,
  sortVersionsNewestFirst,
  stabilityRank,
  versionProfileMatch,
  type ModrinthVersion,
} from '../src/index';

function version(partial: Partial<ModrinthVersion> & { id: string }): ModrinthVersion {
  return {
    project_id: 'P',
    name: partial.id,
    version_number: partial.id,
    version_type: 'release',
    game_versions: ['26.4.1'],
    loaders: ['fabric'],
    date_published: '2026-01-01T00:00:00Z',
    files: [{ url: `https://cdn.modrinth.com/${partial.id}.jar`, filename: `${partial.id}.jar`, primary: true, hashes: { sha1: 'a'.repeat(40) } }],
    dependencies: [],
    ...partial,
  };
}

const versions: ModrinthVersion[] = [
  version({ id: 'release-old', date_published: '2026-01-01T00:00:00Z' }),
  version({ id: 'release-new', date_published: '2026-06-01T00:00:00Z' }),
  version({ id: 'beta-newest', version_type: 'beta', date_published: '2026-12-01T00:00:00Z' }),
  version({ id: 'alpha-newest', version_type: 'alpha', date_published: '2026-12-15T00:00:00Z' }),
  version({ id: 'other-mc', game_versions: ['1.21.11'], date_published: '2026-11-01T00:00:00Z' }),
  version({ id: 'forge-only', loaders: ['forge'], date_published: '2026-11-01T00:00:00Z' }),
];

describe('Modrinth 版本匹配与自动选择', () => {
  it('稳定通道排序：release > beta > alpha', () => {
    expect(stabilityRank('release')).toBeGreaterThan(stabilityRank('beta'));
    expect(stabilityRank('beta')).toBeGreaterThan(stabilityRank('alpha'));
    expect(stabilityRank('unknown')).toBe(0);
  });

  it('只按 MC 版本与加载器筛选', () => {
    const filtered = filterVersionsForProfile(versions, { mcVersion: '26.4.1', loader: 'fabric', projectKind: 'mod' });
    expect(filtered.map((v) => v.id).sort()).toEqual(['alpha-newest', 'beta-newest', 'release-new', 'release-old']);
  });

  it('默认（release 通道）自动选择最新的匹配 release 版本，而不是更新的 beta/alpha', () => {
    const picked = selectVersionForProfile(versions, { mcVersion: '26.4.1', loader: 'fabric', projectKind: 'mod', channel: 'release' });
    expect(picked?.id).toBe('release-new');
  });

  it('允许 beta/alpha 通道时选择日期最新的允许版本', () => {
    expect(selectVersionForProfile(versions, { mcVersion: '26.4.1', loader: 'fabric', projectKind: 'mod', channel: 'beta' })?.id).toBe('beta-newest');
    expect(selectVersionForProfile(versions, { mcVersion: '26.4.1', loader: 'fabric', projectKind: 'mod', channel: 'alpha' })?.id).toBe('alpha-newest');
  });

  it('没有匹配的 release 版本时返回 null（由上层给出可读错误与手动覆盖建议）', () => {
    const betaOnly = versions.filter((v) => v.version_type !== 'release' || v.id === 'other-mc');
    expect(selectVersionForProfile(betaOnly, { mcVersion: '26.4.1', loader: 'fabric', projectKind: 'mod', channel: 'release' })).toBeNull();
  });

  it('加载器不匹配或 MC 版本不匹配时不会被选中', () => {
    expect(selectVersionForProfile(versions, { mcVersion: '26.4.1', loader: 'forge', projectKind: 'mod', channel: 'release' })?.id).toBe('forge-only');
    expect(selectVersionForProfile(versions, { mcVersion: '1.20.1', loader: 'fabric', projectKind: 'mod', channel: 'alpha' })).toBeNull();
  });

  it('资源包不按加载器筛选（loaders 为 minecraft 也能匹配）', () => {
    const packs = [version({ id: 'pack-1', loaders: ['minecraft'], game_versions: ['26.4.1'] })];
    expect(selectVersionForProfile(packs, { mcVersion: '26.4.1', loader: 'fabric', projectKind: 'resourcepack', channel: 'release' })?.id).toBe('pack-1');
    expect(selectVersionForProfile(packs, { mcVersion: '26.4.1', loader: undefined, projectKind: 'resourcepack', channel: 'release' })?.id).toBe('pack-1');
  });

  it('大版本匹配：26.4 与 26.4.1 同族兼容；1.20.1 与 1.21.11 不匹配', () => {
    expect(majorVersionFamily('26.4.1')).toBe('26.4');
    expect(majorVersionFamily('26.4')).toBe('26.4');
    expect(majorVersionFamily('1.21.11')).toBe('1.21');
    expect(majorVersionFamily('1.20.1')).toBe('1.20');
    expect(gameVersionMatch(['26.4'], '26.4.1')).toBe('major');
    expect(gameVersionMatch(['26.4.1', '26.4'], '26.4.1')).toBe('exact');
    expect(gameVersionMatch(['26.3'], '26.4.1')).toBe('none');
    expect(gameVersionMatch(['1.21.11'], '1.20.1')).toBe('none');
    expect(versionProfileMatch(version({ id: 'gca', game_versions: ['26.4'], loaders: ['fabric'] }), { mcVersion: '26.4.1', loader: 'fabric', projectKind: 'mod' })).toEqual({ game: 'major', loader: true, matches: true });
    expect(versionProfileMatch(version({ id: 'gca-forge', game_versions: ['26.4'], loaders: ['forge'] }), { mcVersion: '26.4.1', loader: 'fabric', projectKind: 'mod' })).toEqual({ game: 'major', loader: false, matches: false });
  });

  it('自动选择：优先精确匹配，其次同大版本族；资源包同样适用但不匹配更小版本族', () => {
    const list = [
      version({ id: 'major-newer', game_versions: ['26.4'], date_published: '2026-12-20T00:00:00Z' }),
      version({ id: 'exact-older', game_versions: ['26.4.1'], date_published: '2026-11-01T00:00:00Z' }),
      version({ id: 'old-minor', game_versions: ['26.3'], date_published: '2026-10-01T00:00:00Z' }),
    ];
    expect(filterVersionsForProfile(list, { mcVersion: '26.4.1', loader: 'fabric', projectKind: 'mod' }).map((v) => v.id)).toEqual(['major-newer', 'exact-older']);
    expect(selectVersionForProfile(list, { mcVersion: '26.4.1', loader: 'fabric', projectKind: 'mod', channel: 'release' })?.id).toBe('exact-older');
    // 只有大版本兼容版本时自动选中（GugleCarpetAddition 26.4 → 26.4.1）
    expect(selectVersionForProfile([list[0]!, list[2]!], { mcVersion: '26.4.1', loader: 'fabric', projectKind: 'mod', channel: 'release' })?.id).toBe('major-newer');
    // 资源包：26.3 不会被 26.4.1 自动匹配；26.4 可被 26.4.1 大版本匹配
    const packs = [
      version({ id: 'rp-26.3', game_versions: ['26.3'], loaders: ['minecraft'], date_published: '2026-12-20T00:00:00Z' }),
      version({ id: 'rp-26.4', game_versions: ['26.4'], loaders: ['minecraft'], date_published: '2026-12-01T00:00:00Z' }),
    ];
    expect(selectVersionForProfile(packs, { mcVersion: '26.4.1', projectKind: 'resourcepack', channel: 'release' })?.id).toBe('rp-26.4');
    expect(selectVersionForProfile([packs[0]!], { mcVersion: '26.4.1', projectKind: 'resourcepack', channel: 'release' })).toBeNull();
  });

  it('按发布时间倒序排序并选择主文件', () => {
    expect(sortVersionsNewestFirst(versions).map((v) => v.id)).toEqual([
      'alpha-newest',
      'beta-newest',
      'other-mc',
      'forge-only',
      'release-new',
      'release-old',
    ]);
    const withMultiple = version({
      id: 'multi',
      files: [
        { url: 'https://cdn.modrinth.com/a-sources.jar', filename: 'sources.jar', primary: false, hashes: { sha1: 'a'.repeat(40) } },
        { url: 'https://cdn.modrinth.com/a.jar', filename: 'a.jar', primary: true, hashes: { sha1: 'b'.repeat(40) } },
      ],
    });
    expect(pickPrimaryFile(withMultiple)?.filename).toBe('a.jar');
    expect(pickPrimaryFile(version({ id: 'nofiles', files: [] }))).toBeNull();
  });
});
