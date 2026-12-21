import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyDirectory, isSubPath } from '../src/index';

let tmpRoot = '';

beforeEach(async () => {
  tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-fsutil-test-'));
});

afterEach(async () => {
  await fsp.rm(tmpRoot, { recursive: true, force: true });
});

async function writeTree(root: string): Promise<void> {
  await fsp.mkdir(path.join(root, 'profiles'), { recursive: true });
  await fsp.mkdir(path.join(root, 'library', 'objects', 'ab'), { recursive: true });
  await fsp.writeFile(path.join(root, 'config.json'), '{"formatVersion":1}');
  await fsp.writeFile(path.join(root, 'profiles', 'p1.json'), '{"id":"p1"}');
  await fsp.writeFile(path.join(root, 'profiles', 'skip.tmp'), 'temp');
  await fsp.writeFile(path.join(root, 'library', 'objects', 'ab', 'abcdef'), Buffer.alloc(1024, 7));
}

describe('copyDirectory', () => {
  it('递归复制目录内容并跳过 skip 指定的路径，报告进度与统计', async () => {
    const src = path.join(tmpRoot, 'src');
    const dest = path.join(tmpRoot, 'dest');
    await writeTree(src);
    const progress: number[] = [];
    const result = await copyDirectory(src, dest, {
      skip: (rel) => rel.endsWith('.tmp'),
      onProgress: (p) => progress.push(p.files),
    });
    expect(result.files).toBe(3);
    expect(result.bytes).toBeGreaterThanOrEqual(1024);
    expect(progress.length).toBeGreaterThan(0);
    expect(await fsp.readFile(path.join(dest, 'config.json'), 'utf8')).toBe('{"formatVersion":1}');
    expect(await fsp.readFile(path.join(dest, 'profiles', 'p1.json'), 'utf8')).toBe('{"id":"p1"}');
    expect((await fsp.stat(path.join(dest, 'library', 'objects', 'ab', 'abcdef'))).size).toBe(1024);
    await expect(fsp.access(path.join(dest, 'profiles', 'skip.tmp'))).rejects.toThrow();
  });

  it('源目录不存在时返回零统计且不报错；复制到自身为空操作；复制到子目录报错', async () => {
    const dest = path.join(tmpRoot, 'dest-empty');
    expect(await copyDirectory(path.join(tmpRoot, 'missing'), dest)).toEqual({ files: 0, bytes: 0, links: 0 });
    const src = path.join(tmpRoot, 'src');
    await writeTree(src);
    expect(await copyDirectory(src, src)).toEqual({ files: 0, bytes: 0, links: 0 });
    await expect(copyDirectory(src, path.join(src, 'nested'))).rejects.toMatchObject({ code: 'COPY_INVALID' });
  });

  it('已取消的信号会中止复制', async () => {
    const src = path.join(tmpRoot, 'src');
    await writeTree(src);
    const controller = new AbortController();
    controller.abort();
    await expect(copyDirectory(src, path.join(tmpRoot, 'dest'), { signal: controller.signal })).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('符号链接按原目标重建或回退为复制内容', async () => {
    const src = path.join(tmpRoot, 'src');
    const dest = path.join(tmpRoot, 'dest');
    await fsp.mkdir(src, { recursive: true });
    await fsp.writeFile(path.join(src, 'real.txt'), 'hello');
    let created = false;
    try {
      await fsp.symlink(path.join(src, 'real.txt'), path.join(src, 'link.txt'), 'file');
      created = true;
    } catch {
      created = false; // Windows 无权限时跳过符号链接断言
    }
    if (!created) return;
    const result = await copyDirectory(src, dest);
    expect(result.files).toBe(1);
    expect(result.links).toBe(1);
    expect(await fsp.readFile(path.join(dest, 'real.txt'), 'utf8')).toBe('hello');
    expect(await fsp.readFile(path.join(dest, 'link.txt'), 'utf8')).toBe('hello');
  });
});

describe('isSubPath', () => {
  it('判断子路径关系', () => {
    expect(isSubPath('H:/data/library', 'H:/data/library/objects')).toBe(true);
    expect(isSubPath('H:/data/library', 'H:/data/library')).toBe(true);
    expect(isSubPath('H:/data/library', 'H:/data/library2')).toBe(false);
    expect(isSubPath('H:/data/library', 'H:/data/other')).toBe(false);
  });
});
