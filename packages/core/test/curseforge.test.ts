import { describe, expect, it } from 'vitest';
import { CurseForgeClient, HttpClient, cfFileHashes, cfLoaderName, cfLoaderType } from '../src/index';

interface CallRecord {
  url: string;
  headers: Record<string, string>;
}

function makeStudyFetch(responses: Record<string, unknown>): { fetchImpl: (url: string, init?: { headers?: Record<string, string> }) => Promise<Response>; calls: CallRecord[] } {
  const calls: CallRecord[] = [];
  const fetchImpl = async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, headers: init?.headers ?? {} });
    const pathname = new URL(url).pathname;
    const key = Object.keys(responses).find((k) => pathname === k);
    if (!key) return new Response(JSON.stringify({ error: 'not found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify(responses[key]), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetchImpl, calls };
}

describe('CurseForge 客户端', () => {
  it('未配置 API Key 时拒绝请求并给出配置建议（不会无 key 下载）', async () => {
    const { fetchImpl, calls } = makeStudyFetch({});
    const client = new CurseForgeClient(new HttpClient({ mirror: 'official', fetchImpl: fetchImpl as never }), '');
    expect(client.hasKey).toBe(false);
    await expect(client.searchMods({ query: 'jei' })).rejects.toMatchObject({ code: 'CURSEFORGE_NO_API_KEY' });
    expect(calls).toHaveLength(0);
  });

  it('请求携带 x-api-key，并解析搜索/文件/下载地址', async () => {
    const mod = { id: 238222, gameId: 432, name: 'Just Enough Items', slug: 'jei', summary: 'View Items and Recipes', classId: 6, downloadCount: 1000 };
    const file = {
      id: 5000001,
      modId: 238222,
      displayName: 'JEI 1.0',
      fileName: 'jei-1.0.jar',
      releaseType: 1,
      fileDate: '2026-06-01T00:00:00Z',
      fileLength: 1234,
      hashes: [
        { value: 'a'.repeat(40), algo: 1 },
        { value: 'b'.repeat(32), algo: 2 },
      ],
      downloadUrl: null,
      gameVersions: ['1.0-test', 'Fabric'],
      dependencies: [{ modId: 999, relationType: 3 }],
    };
    const { fetchImpl, calls } = makeStudyFetch({
      '/v1/mods/search': { data: [mod] },
      '/v1/mods/238222': { data: mod },
      '/v1/mods/238222/files': { data: [file] },
      '/v1/mods/238222/files/5000001': { data: file },
      '/v1/mods/238222/files/5000001/download-url': { data: 'https://edge.forgecdn.net/files/jei-1.0.jar' },
    });
    const client = new CurseForgeClient(new HttpClient({ mirror: 'official', fetchImpl: fetchImpl as never }), 'secret-key');
    expect(client.hasKey).toBe(true);

    const mods = await client.searchMods({ query: 'jei', gameVersion: '1.0-test', modLoaderType: cfLoaderType('fabric') ?? undefined });
    expect(mods[0]).toMatchObject({ slug: 'jei', name: 'Just Enough Items' });
    expect(calls[0]!.headers['x-api-key']).toBe('secret-key');
    expect(calls[0]!.url).toContain('gameId=432');
    expect(calls[0]!.url).toContain('gameVersion=1.0-test');
    expect(calls[0]!.url).toContain('modLoaderType=4');

    const bySlug = await client.getModBySlug('JEI');
    expect(bySlug?.id).toBe(238222);

    const files = await client.listFiles(238222, { gameVersion: '1.0-test', modLoaderType: 4 });
    expect(files).toHaveLength(1);
    expect(cfFileHashes(files[0]!)).toEqual({ sha1: 'a'.repeat(40), md5: 'b'.repeat(32) });

    // downloadUrl 为空时通过专用接口获取
    const url = await client.getDownloadUrl(238222, 5000001);
    expect(url).toBe('https://edge.forgecdn.net/files/jei-1.0.jar');

    expect(cfLoaderName('fabric')).toBe('Fabric');
    expect(cfLoaderName('neoforge')).toBe('NeoForge');
    expect(cfLoaderName('vanilla')).toBeNull();
    expect(cfLoaderType('forge')).toBe(1);
    expect(cfLoaderType('quilt')).toBe(5);
  });

  it('作者禁止分发（download-url 返回空）时给出可读错误与建议', async () => {
    const { fetchImpl } = makeStudyFetch({ '/v1/mods/1/files/2/download-url': { data: null } });
    const client = new CurseForgeClient(new HttpClient({ mirror: 'official', fetchImpl: fetchImpl as never }), 'secret-key');
    await expect(client.getDownloadUrl(1, 2)).rejects.toMatchObject({ code: 'CURSEFORGE_NO_DOWNLOAD' });
    try {
      await client.getDownloadUrl(1, 2);
    } catch (error) {
      expect((error as { suggestion?: string }).suggestion).toContain('手动下载');
    }
  });
});
