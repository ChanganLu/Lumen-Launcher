import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Downloader, LauncherError, hashBuffer } from '../src/index';

const payload = Buffer.from('hello lumen launcher '.repeat(200), 'utf8');
const sha1 = hashBuffer(payload, ['sha1']).sha1!;
const sha256 = hashBuffer(payload, ['sha256']).sha256!;
// 与 payload 等长但内容不同，用于模拟被损坏的镜像响应
const corrupted = Buffer.from(payload);
corrupted[0] = corrupted[0] === 0x41 ? 0x42 : 0x41;

let server: http.Server;
let baseUrl = '';
let hits: Record<string, number> = {};
let alwaysCorrupt = false;
let tmpRoot = '';

beforeAll(async () => {
  tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-dl-test-'));
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    hits[url.pathname] = (hits[url.pathname] ?? 0) + 1;
    switch (url.pathname) {
      case '/good':
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        res.end(payload);
        return;
      case '/sha256':
        // 正确的 SHA256 但错误的 SHA1，用于验证多哈希同时校验
        res.writeHead(200);
        res.end(payload);
        return;
      case '/corrupt':
        res.writeHead(200);
        res.end(corrupted);
        return;
      case '/flaky':
        res.writeHead(200);
        res.end(alwaysCorrupt ? corrupted : payload);
        return;
      case '/missing':
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('not found');
        return;
      case '/error':
        res.writeHead(500);
        res.end('boom');
        return;
      case '/wrong-length':
        res.writeHead(200);
        res.end(payload.subarray(0, 10));
        return;
      default:
        res.writeHead(404);
        res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fsp.rm(tmpRoot, { recursive: true, force: true });
});

beforeEach(() => {
  hits = {};
  alwaysCorrupt = false;
});

function makeDownloader(overrides?: { retriesPerUrl?: number }): Downloader {
  return new Downloader({ concurrency: 4, retriesPerUrl: overrides?.retriesPerUrl ?? 1, retryDelayMs: 5, timeoutMs: 5000, idleTimeoutMs: 5000 });
}

describe('Downloader', () => {
  it('下载并校验 SHA1 后写入目标文件', async () => {
    const dest = path.join(tmpRoot, 'ok.bin');
    const result = await makeDownloader().downloadOne({ urls: [`${baseUrl}/good`], destPath: dest, sha1, size: payload.byteLength, label: 'ok' });
    expect(result).toBe('downloaded');
    expect(await fsp.readFile(dest)).toEqual(payload);
  });

  it('已存在且大小一致时跳过下载', async () => {
    const dest = path.join(tmpRoot, 'skip.bin');
    const downloader = makeDownloader();
    await downloader.downloadOne({ urls: [`${baseUrl}/good`], destPath: dest, sha1, size: payload.byteLength });
    const before = hits['/good'] ?? 0;
    const second = await downloader.downloadOne({ urls: [`${baseUrl}/good`], destPath: dest, sha1, size: payload.byteLength });
    expect(second).toBe('skipped');
    expect(hits['/good'] ?? 0).toBe(before);
  });

  it('哈希不匹配时拒绝落盘并清理临时文件', async () => {
    const dir = path.join(tmpRoot, 'mismatch');
    const dest = path.join(dir, 'bad.bin');
    await expect(
      makeDownloader({ retriesPerUrl: 0 }).downloadOne({ urls: [`${baseUrl}/corrupt`], destPath: dest, sha1 }),
    ).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED' });
    const entries = await fsp.readdir(dir).catch(() => []);
    expect(entries).toEqual([]);
    // 错误应包含可读建议
    try {
      await makeDownloader({ retriesPerUrl: 0 }).downloadOne({ urls: [`${baseUrl}/corrupt`], destPath: dest, sha1 });
    } catch (error) {
      expect(error).toBeInstanceOf(LauncherError);
      expect((error as LauncherError).suggestion).toContain('重试');
    }
  });

  it('损坏的镜像失败后重试并回退到备用源', async () => {
    const dest = path.join(tmpRoot, 'fallback.bin');
    const result = await makeDownloader({ retriesPerUrl: 1 }).downloadOne({
      urls: [`${baseUrl}/corrupt`, `${baseUrl}/good`],
      destPath: dest,
      sha1,
      size: payload.byteLength,
    });
    expect(result).toBe('downloaded');
    expect(await fsp.readFile(dest)).toEqual(payload);
    expect(hits['/corrupt']).toBe(2); // 重试 1 次 => 共 2 次
    expect(hits['/good']).toBe(1);
  });

  it('首要源 404 时直接切换到备用源', async () => {
    const dest = path.join(tmpRoot, 'fallback404.bin');
    await makeDownloader({ retriesPerUrl: 2 }).downloadOne({ urls: [`${baseUrl}/missing`, `${baseUrl}/good`], destPath: dest, sha1 });
    expect(hits['/missing']).toBe(1); // 4xx 不重试
    expect(hits['/good']).toBe(1);
  });

  it('5xx 会按次数重试', async () => {
    const dest = path.join(tmpRoot, 'retry500.bin');
    await expect(
      makeDownloader({ retriesPerUrl: 2 }).downloadOne({ urls: [`${baseUrl}/error`], destPath: dest, sha1 }),
    ).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED' });
    expect(hits['/error']).toBe(3); // 1 次初始 + 2 次重试
  });

  it('文件大小不符时判定失败', async () => {
    const dest = path.join(tmpRoot, 'wrong-length.bin');
    await expect(
      makeDownloader({ retriesPerUrl: 0 }).downloadOne({ urls: [`${baseUrl}/wrong-length`], destPath: dest, sha1, size: payload.byteLength }),
    ).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED' });
  });

  it('同时校验 SHA1 与 SHA256；缺少哈希时拒绝下载', async () => {
    const dest = path.join(tmpRoot, 'multi.bin');
    await makeDownloader({ retriesPerUrl: 0 }).downloadOne({ urls: [`${baseUrl}/good`], destPath: dest, sha1, sha256 });
    expect(await fsp.readFile(dest)).toEqual(payload);
    await expect(
      makeDownloader().downloadOne({ urls: [`${baseUrl}/good`], destPath: path.join(tmpRoot, 'nohash.bin') }),
    ).rejects.toMatchObject({ code: 'MISSING_HASH' });
  });

  it('downloadAll 汇总进度并统计下载/跳过/失败数量', async () => {
    const dir = path.join(tmpRoot, 'batch');
    const downloader = makeDownloader({ retriesPerUrl: 0 });
    const tasks = [
      { urls: [`${baseUrl}/good`], destPath: path.join(dir, 'a.bin'), sha1, size: payload.byteLength },
      { urls: [`${baseUrl}/good`], destPath: path.join(dir, 'b.bin'), sha1, size: payload.byteLength },
      { urls: [`${baseUrl}/missing`], destPath: path.join(dir, 'c.bin'), sha1, size: payload.byteLength },
    ];
    const snapshots: number[] = [];
    const result = await downloader.downloadAll(tasks, {
      onProgress: (snap) => snapshots.push(snap.done),
    });
    expect(result.downloaded).toBe(2);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]!.error.code).toBe('DOWNLOAD_FAILED');
    expect(snapshots.length).toBeGreaterThan(0);
    expect(Math.max(...snapshots)).toBe(3);
  });
});
