import { describe, expect, it } from 'vitest';
import {
  filterVersionsForProfile,
  pickPrimaryFile,
  selectVersionForProfile,
  sortVersionsNewestFirst,
  stabilityRank,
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
