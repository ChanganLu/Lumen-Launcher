import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG,
  LauncherError,
  ProfileStore,
  lockMatchesProfile,
  normalizeProfile,
  sanitizeConfig,
  slugifyProfileId,
  type Profile,
  type ProfileLock,
  type Requirement,
} from '../src/index';

let tmpRoot = '';

beforeEach(async () => {
  tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-profile-test-'));
});

afterEach(async () => {
  await fsp.rm(tmpRoot, { recursive: true, force: true });
});

function sampleLock(overrides?: Partial<ProfileLock>): ProfileLock {
  return {
    resolvedAt: '2026-12-21T00:00:00.000Z',
    platform: 'windows-x64',
    minecraft: {
      version: '26.4.1',
      versionJsonSha1: '1'.repeat(40),
      client: { url: 'https://piston-data.mojang.com/client.jar', sha1: '2'.repeat(40), size: 42 },
      assetIndex: { id: '36', sha1: '3'.repeat(40), url: 'https://piston-meta.mojang.com/36.json' },
      java: { component: 'java-runtime-epsilon', majorVersion: 25 },
    },
    loader: {
      type: 'fabric',
      version: '0.20.1',
      effectiveVersionId: 'fabric-loader-0.20.1-26.4.1',
      mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient',
      profileSha1: '4'.repeat(40),
      effectiveVersionJsonSha1: '5'.repeat(40),
    },
    libraries: [],
    natives: [],
    mods: [
      {
        source: 'modrinth',
        project: 'sodium',
        projectId: 'AANobbMI',
        title: 'Sodium',
        versionId: 'Q5eO2uNw',
        versionNumber: 'mc26.4-0.9.4-fabric',
        versionType: 'release',
        filename: 'sodium-fabric-0.9.4+mc26.4.jar',
        url: 'https://cdn.modrinth.com/sodium.jar',
        sha1: '6'.repeat(40),
        mode: 'auto',
        channel: 'release',
      },
    ],
    resourcepacks: [],
    ...overrides,
  };
}

function sampleProfile(overrides?: Partial<Profile>): Profile {
  return normalizeProfile({
    id: 'fabric-test',
    name: 'Fabric 测试',
    minecraft: '26.4.1',
    loader: { type: 'fabric', version: '0.20.1' },
    mods: [{ source: 'modrinth', project: 'sodium', mode: 'auto' }],
    resourcepacks: [],
    java: { extraArgs: [] },
    storage: { strategy: 'copy' },
    ...overrides,
  });
}

describe('Profile 规范化与校验', () => {
  it('填充默认值并生成可读结构', () => {
    const profile = normalizeProfile({ name: 'My Profile', minecraft: '26.4.1' }, { id: 'my-profile' });
    expect(profile).toMatchObject({
      formatVersion: 1,
      id: 'my-profile',
      side: 'client',
      loader: { type: 'vanilla' },
      mods: [],
      resourcepacks: [],
      resolution: null,
      storage: { strategy: 'copy' },
    });
    expect(profile.java.extraArgs).toEqual([]);
  });

  it('缺少名称/MC 版本、内存倒挂等给出可读错误', () => {
    expect(() => normalizeProfile({ name: '', minecraft: '26.4.1' }, { id: 'x' })).toThrowError(/名称不能为空/);
    expect(() => normalizeProfile({ name: 'A', minecraft: '' }, { id: 'x' })).toThrowError(/Minecraft 版本/);
    expect(() => normalizeProfile({ name: 'A', minecraft: '26.4.1', java: { minMemoryMb: 4096, maxMemoryMb: 1024 } }, { id: 'x' })).toThrowError(/最小内存/);
    expect(() => normalizeProfile({ name: 'A', minecraft: '26.4.1', mods: [{ project: '', mode: 'auto' }] }, { id: 'x' })).toThrowError(/缺少项目名/);
    expect(() => normalizeProfile({ name: 'A', minecraft: '26.4.1', mods: [{ project: 'sodium', mode: 'pinned' }] }, { id: 'x' })).toThrowError(/缺少具体版本/);
  });

  it('slugifyProfileId 支持 ASCII 名称并为非 ASCII 名称回退到唯一前缀', () => {
    expect(slugifyProfileId('My Fabric 26.4.1!')).toBe('my-fabric-26-4-1');
    expect(slugifyProfileId('纯中文配置')).toMatch(/^profile-[0-9a-z]+$/);
  });

  it('配置合并与镜像默认值', () => {
    expect(DEFAULT_CONFIG.mirror).toBe('official');
    expect(DEFAULT_CONFIG.experimentalSharedStorage).toBe(false);
    expect(sanitizeConfig({ mirror: 'bmclapi', experimentalSharedStorage: true, download: { concurrency: 999 } })).toMatchObject({
      mirror: 'bmclapi',
      experimentalSharedStorage: true,
      download: { concurrency: 64 },
    });
    // 非法值回退默认
    expect(sanitizeConfig({ mirror: 'nope' }).mirror).toBe('official');
    // 界面语言：默认英文，可切换中文；非法值回退英文
    expect(DEFAULT_CONFIG.language).toBe('en');
    expect(sanitizeConfig({}).language).toBe('en');
    expect(sanitizeConfig({ language: 'zh' }).language).toBe('zh');
    expect(sanitizeConfig({ language: 'fr' }).language).toBe('en');
  });
});

describe('Profile 锁文件存储', () => {
  it('保存为人类可读 JSON 并可重新读取', async () => {
    const store = new ProfileStore(tmpRoot);
    const profile = sampleProfile();
    profile.locked = sampleLock();
    await store.save(profile);

    const file = store.profilePath('fabric-test');
    const text = await fsp.readFile(file, 'utf8');
    expect(text).toContain('\n  "name": "Fabric 测试",');
    expect(text).toContain('"locked"');
    const parsedRaw = JSON.parse(text);
    expect(parsedRaw.loader).toEqual({ type: 'fabric', version: '0.20.1' });
    expect(parsedRaw.locked.mods[0].versionNumber).toBe('mc26.4-0.9.4-fabric');

    const loaded = await store.get('fabric-test');
    expect(loaded.name).toBe('Fabric 测试');
    expect(loaded.locked?.mods[0]!.sha1).toBe('6'.repeat(40));
    expect(loaded.mods).toEqual([{ source: 'modrinth', project: 'sodium', mode: 'auto' }]);
  });

  it('损坏的锁文件不会让整个列表崩溃，并给出可读错误', async () => {
    const store = new ProfileStore(tmpRoot);
    await store.save(sampleProfile());
    await fsp.writeFile(store.profilePath('broken'), '{ not json', 'utf8');
    const list = await store.listWithErrors();
    expect(list.profiles).toHaveLength(1);
    expect(list.errors).toHaveLength(1);
    expect(list.errors[0]!.file).toBe('broken.json');
    expect(list.errors[0]!.message).toContain('解析失败');
    await expect(store.get('broken')).rejects.toBeInstanceOf(LauncherError);
    await expect(store.get('missing')).rejects.toMatchObject({ code: 'PROFILE_NOT_FOUND' });
  });

  it('allocateId 自动去重', async () => {
    const store = new ProfileStore(tmpRoot);
    await store.save(sampleProfile({ id: 'test' }));
    expect(await store.allocateId('test')).toBe('test-2');
    expect(await store.allocateId('test', 'custom')).toBe('custom');
    expect(await store.allocateId('test', 'test')).toBe('test-2');
  });
});

describe('锁文件过期判断（lockMatchesProfile）', () => {
  it('声明与锁文件一致时为最新', () => {
    const profile = sampleProfile();
    profile.locked = sampleLock();
    expect(lockMatchesProfile(profile)).toBe(true);
  });

  it('依赖条目（dependencyOf）不算作多余声明', () => {
    const profile = sampleProfile();
    const lock = sampleLock();
    lock.mods.push({
      source: 'modrinth',
      project: 'fabric-api',
      projectId: 'P7dR8mSH',
      title: 'Fabric API',
      versionId: 'dep1',
      versionNumber: '0.100.0',
      versionType: 'release',
      filename: 'fabric-api.jar',
      url: 'https://cdn.modrinth.com/fabric-api.jar',
      sha1: '7'.repeat(40),
      mode: 'auto',
      channel: 'release',
      dependencyOf: 'sodium',
    });
    profile.locked = lock;
    expect(lockMatchesProfile(profile)).toBe(true);
  });

  it('Minecraft 版本、加载器版本、模组声明变化或手动覆盖变化都视为过期', () => {
    const base = sampleProfile();
    base.locked = sampleLock();
    expect(lockMatchesProfile({ ...base, minecraft: '1.21.11' })).toBe(false);
    expect(lockMatchesProfile({ ...base, loader: { type: 'vanilla' } })).toBe(false);
    expect(lockMatchesProfile({ ...base, loader: { type: 'fabric', version: '0.21.0' } })).toBe(false);

    const pinned: Requirement = { source: 'modrinth', project: 'sodium', mode: 'pinned', pinnedVersionId: 'other-version' };
    expect(lockMatchesProfile({ ...base, mods: [pinned] })).toBe(false);
    expect(lockMatchesProfile({ ...base, mods: [] })).toBe(false);
    expect(lockMatchesProfile({ ...base, mods: [{ source: 'modrinth', project: 'lithium', mode: 'auto' }] })).toBe(false);

    const betaProfile = sampleProfile({ mods: [{ source: 'modrinth', project: 'sodium', mode: 'auto', channel: 'beta' }] });
    betaProfile.locked = sampleLock();
    expect(lockMatchesProfile(betaProfile)).toBe(false);

    expect(lockMatchesProfile({ ...base, locked: undefined })).toBe(false);
  });
});
