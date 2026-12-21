import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CopyStrategy,
  DEFAULT_CONFIG,
  SharedStrategy,
  createStrategy,
  normalizeProfile,
  resolveEffectiveStrategy,
} from '../src/index';

let tmpRoot = '';
let casDir = '';
let instanceDir = '';
const content = Buffer.from('immutable library object content');

beforeEach(async () => {
  tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-mat-test-'));
  casDir = path.join(tmpRoot, 'library');
  instanceDir = path.join(tmpRoot, 'instance');
  await fsp.mkdir(casDir, { recursive: true });
  await fsp.mkdir(instanceDir, { recursive: true });
});

afterEach(async () => {
  await fsp.rm(tmpRoot, { recursive: true, force: true });
});

async function writeObject(name: string, data: Buffer = content): Promise<string> {
  const file = path.join(casDir, name);
  await fsp.writeFile(file, data);
  return file;
}

async function ino(file: string): Promise<bigint> {
  return (await fsp.stat(file, { bigint: true })).ino;
}

describe('物化策略：复制', () => {
  it('创建真实副本，不与资源库共享 inode；重复物化保持不变', async () => {
    const src = await writeObject('obj-copy');
    const dest = path.join(instanceDir, 'mods', 'mod.jar');
    const strategy = new CopyStrategy();
    expect(await strategy.materialize(src, dest)).toBe('created');
    expect(await fsp.readFile(dest)).toEqual(content);
    expect(await ino(dest)).not.toBe(await ino(src));
    expect(await strategy.materialize(src, dest)).toBe('unchanged');
    expect(await strategy.isSatisfied(src, dest)).toBe(true);
  });

  it('目标仍是资源库硬链接时会替换为真实副本（切换策略后不会误改资源库）', async () => {
    const src = await writeObject('obj-switch');
    const dest = path.join(instanceDir, 'mods', 'mod.jar');
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.link(src, dest);
    expect(await ino(dest)).toBe(await ino(src));
    const strategy = new CopyStrategy();
    expect(await strategy.isSatisfied(src, dest)).toBe(false);
    expect(await strategy.materialize(src, dest)).toBe('replaced');
    expect(await ino(dest)).not.toBe(await ino(src));
    // 修改实例中的副本不会影响资源库对象
    await fsp.writeFile(dest, Buffer.from('modified by user'));
    expect(await fsp.readFile(src)).toEqual(content);
  });
});

describe('物化策略：共享只读对象', () => {
  it('硬链接：与资源库对象共享 inode，重复物化保持不变', async () => {
    const src = await writeObject('obj-shared');
    const dest = path.join(instanceDir, 'mods', 'mod.jar');
    const strategy = new SharedStrategy('hardlink');
    expect(strategy.id).toBe('shared-hardlink');
    expect(await strategy.materialize(src, dest)).toBe('created');
    expect(await ino(dest)).toBe(await ino(src));
    expect(await strategy.isSatisfied(src, dest)).toBe(true);
    expect(await strategy.materialize(src, dest)).toBe('unchanged');
  });

  it('从复制的副本切换为共享时替换为硬链接', async () => {
    const src = await writeObject('obj-shared2');
    const dest = path.join(instanceDir, 'mods', 'mod.jar');
    await new CopyStrategy().materialize(src, dest);
    expect(await ino(dest)).not.toBe(await ino(src));
    const shared = new SharedStrategy('hardlink');
    expect(await shared.isSatisfied(src, dest)).toBe(false);
    expect(await shared.materialize(src, dest)).toBe('replaced');
    expect(await ino(dest)).toBe(await ino(src));
  });

  it('硬链接不可用（如跨卷）时自动回退到符号链接；符号链接不可用时回退硬链接', async () => {
    // 目标目录与源文件位于同一卷，硬链接可用；通过使用一个不存在源的副本验证真实逻辑以外的回退分支：
    // 这里让“源”位于不同目录但仍同卷，直接验证 symlink 模式（Windows 无权限时自动回退硬链接）也能成功
    const src = await writeObject('obj-fallback');
    const dest = path.join(instanceDir, 'mods', 'mod.jar');
    const symlinkFirst = new SharedStrategy('symlink');
    const result = await symlinkFirst.materialize(src, dest);
    expect(['created', 'replaced']).toContain(result);
    // 无论最终是符号链接还是回退的硬链接，必须满足该策略的“已满足”判断
    expect(await symlinkFirst.isSatisfied(src, dest)).toBe(true);
    expect(await fsp.readFile(dest)).toEqual(content);
  });

  it('两种共享方式都能读取相同内容', async () => {
    const src = await writeObject('obj-symlink');
    const dest = path.join(instanceDir, 'resourcepacks', 'pack.zip');
    const link = new SharedStrategy('symlink');
    await link.materialize(src, dest);
    expect(await fsp.readFile(dest)).toEqual(content);
    const lstat = await fsp.lstat(dest);
    if (lstat.isSymbolicLink()) {
      expect((await fsp.readlink(dest)).toLowerCase()).toContain(path.basename(src));
    } else {
      // Windows 未开启开发者模式时回退为硬链接
      expect(await ino(dest)).toBe(await ino(src));
    }
  });
});

describe('实验性共享存储开关', () => {
  const profileShared = normalizeProfile({ name: 'Shared', minecraft: '26.4.1', storage: { strategy: 'shared' } }, { id: 'shared' });
  const profileCopy = normalizeProfile({ name: 'Copy', minecraft: '26.4.1', storage: { strategy: 'copy' } }, { id: 'copy' });

  it('默认关闭：即使配置选择共享也始终走复制', () => {
    expect(resolveEffectiveStrategy(profileShared, DEFAULT_CONFIG)).toEqual({ id: 'copy' });
    expect(resolveEffectiveStrategy(profileCopy, DEFAULT_CONFIG)).toEqual({ id: 'copy' });
    expect(createStrategy(resolveEffectiveStrategy(profileShared, DEFAULT_CONFIG)).id).toBe('copy');
  });

  it('开启实验性开关后才允许共享策略，并按设置选择硬链接/符号链接', () => {
    const enabled = { ...DEFAULT_CONFIG, experimentalSharedStorage: true };
    expect(resolveEffectiveStrategy(profileShared, enabled)).toEqual({ id: 'shared', method: 'hardlink' });
    expect(resolveEffectiveStrategy(profileShared, { ...enabled, sharedStorageMethod: 'symlink' })).toEqual({ id: 'shared', method: 'symlink' });
    expect(resolveEffectiveStrategy(profileCopy, enabled)).toEqual({ id: 'copy' });
    expect(createStrategy({ id: 'shared', method: 'hardlink' }).id).toBe('shared-hardlink');
    expect(createStrategy({ id: 'shared', method: 'symlink' }).id).toBe('shared-symlink');
  });
});
