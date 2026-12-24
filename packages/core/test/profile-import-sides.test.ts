import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LauncherContext,
  hashBuffer,
  normalizeProfile,
  silentLogger,
  type Requirement,
  type ServerDetails,
} from '../src/index';

function fabricJar(modId: string, environment: 'client' | 'server' | '*'): Buffer {
  return Buffer.from(
    zipSync({
      'fabric.mod.json': strToU8(
        JSON.stringify({ schemaVersion: 1, id: modId, version: '1.0.0', name: modId, environment, depends: { minecraft: '>=1.20' } }),
      ),
    }),
  );
}

function localReq(modId: string, sha1: string, side?: 'client' | 'server' | 'both' | 'unknown'): Requirement {
  return {
    source: 'local',
    project: `local:${modId}`,
    title: modId,
    mode: 'pinned',
    pinnedVersionId: sha1,
    pinnedVersionNumber: '1.0.0',
    local: {
      filename: `${modId}.jar`,
      sha1,
      size: 100,
      format: 'fabric',
      modId,
      version: '1.0.0',
      ...(side ? { side } : {}),
    },
  };
}

describe('从配置导入服务端：适用侧解析与逐模组保留选择', () => {
  let tmp = '';
  afterEach(async () => {
    await fsp.rm(tmp, { recursive: true, force: true });
  });

  it('getProfileModSides 使用资源库元数据、资源库文件内容与 Modrinth 项目数据（旧锁文件无 side 时不再显示未知）', async () => {
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-import-sides-'));
    const fetched: string[] = [];
    const fetchImpl = async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      fetched.push(url);
      if (url.includes('/v2/project/sodium-test')) {
        return new Response(
          JSON.stringify({
            id: 'P_SODIUM',
            slug: 'sodium-test',
            title: 'Sodium Test',
            description: 'client mod',
            project_type: 'mod',
            client_side: 'required',
            server_side: 'unsupported',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      throw new Error(`unexpected fetch: ${url}`);
    };
    const ctx = await LauncherContext.open({ dataDir: tmp, fetchImpl: fetchImpl as never, logger: silentLogger });

    // 1) 本地条目没有 local.side，但资源库索引元数据已有 side=server
    const bytesA = fabricJar('srv_meta', 'server');
    const shaA = hashBuffer(bytesA, ['sha1']).sha1!;
    await ctx.library.addBuffer(bytesA, { kind: 'mod', name: 'srv_meta.jar', source: 'local', side: 'server' });
    // 2) 本地条目与索引都没有 side，需要读取资源库中的文件（fabric.mod.json environment=client）
    const bytesB = fabricJar('client_bytes', 'client');
    const shaB = hashBuffer(bytesB, ['sha1']).sha1!;
    await ctx.library.addBuffer(bytesB, { kind: 'mod', name: 'client_bytes.jar', source: 'local' });
    await ctx.library.saveIndex();

    const profile = normalizeProfile(
      {
        id: 'sidep',
        name: 'Side Profile',
        minecraft: '1.21.11',
        loader: { type: 'fabric', version: '0.18.1' },
        mods: [
          localReq('srv_meta', shaA),
          localReq('client_bytes', shaB),
          { source: 'modrinth', project: 'sodium-test', title: 'Sodium Test', mode: 'auto', channel: 'release' },
        ],
        resourcepacks: [],
      },
      { id: 'sidep' },
    );
    await ctx.profiles.save(profile);

    const { sides } = await ctx.getProfileModSides('sidep');
    expect(sides).toEqual(['server', 'client', 'client']);
    expect(fetched.some((url) => url.includes('/v2/project/sodium-test'))).toBe(true);

    // 已带 local.side 的条目直接命中，无需网络
    const preset = normalizeProfile(
      {
        id: 'preset',
        name: 'Preset Profile',
        minecraft: '1.21.11',
        loader: { type: 'fabric', version: '0.18.1' },
        mods: [localReq('preset_mod', 'c'.repeat(40), 'client')],
        resourcepacks: [],
      },
      { id: 'preset' },
    );
    await ctx.profiles.save(preset);
    expect((await ctx.getProfileModSides('preset')).sides).toEqual(['client']);
  });

  it('keepMods / excludeMods 支持逐模组选择保留与否（滑块语义）', async () => {
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-import-decisions-'));
    const ctx = await LauncherContext.open({ dataDir: tmp, fetchImpl: async () => Promise.reject(new Error('no network')), logger: silentLogger });
    const mods = [
      localReq('mod_client', 'a'.repeat(40), 'client'),
      localReq('mod_server', 'b'.repeat(40), 'server'),
      localReq('mod_both', 'c'.repeat(40), 'both'),
      localReq('mod_unknown', 'd'.repeat(40), 'unknown'),
    ];
    const profile = normalizeProfile(
      { id: 'dec', name: 'Decision Profile', minecraft: '26.4.1', loader: { type: 'fabric', version: '0.20.1' }, mods, resourcepacks: [] },
      { id: 'dec' },
    );
    await ctx.profiles.save(profile);

    const added: Partial<Requirement>[] = [];
    const fakeServer = { id: 'srv', name: 'Srv', mods: [], lockedMods: [] } as unknown as ServerDetails;
    (ctx as unknown as { createServer: (input: unknown) => Promise<ServerDetails> }).createServer = async () => fakeServer;
    (ctx as unknown as { addServerMod: (id: string, req: Partial<Requirement>) => Promise<ServerDetails> }).addServerMod = async (_id, req) => {
      added.push(req);
      return fakeServer;
    };
    (ctx as unknown as { getServer: (id: string) => Promise<ServerDetails> }).getServer = async () => fakeServer;

    // 工具栏键：source:projectId/project（本地条目为 local:local:mod_x）；同时测试按标题/项目名匹配
    const result = await ctx.importProfileToServer({
      profileId: 'dec',
      keepMods: ['local:local:mod_both', 'mod_client'],
      excludeMods: ['local:local:mod_server'],
    });
    expect(result.importedMods).toEqual(['mod_client', 'mod_both', 'mod_unknown']);
    expect(result.forcedKeptMods).toEqual(['mod_client']);
    expect(result.skippedClientMods).toEqual([]);
    expect(result.excludedMods.map((m) => m.title)).toEqual(['mod_server']);
    expect(added.map((r) => r.title)).toEqual(['mod_client', 'mod_both', 'mod_unknown']);
    expect(added[0]!.local?.allowIncompatible).toBe(true);

    // 手动关闭一个默认保留的双端模组；仅客户端模组保持默认不保留
    added.length = 0;
    const second = await ctx.importProfileToServer({ profileId: 'dec', excludeMods: ['local:local:mod_both'] });
    expect(second.importedMods).toEqual(['mod_server', 'mod_unknown']);
    expect(second.skippedClientMods.map((m) => m.title)).toEqual(['mod_client']);
    expect(second.excludedMods.map((m) => m.title)).toEqual(['mod_both']);
    expect(second.forcedKeptMods).toEqual([]);
    expect(added.map((r) => r.title)).toEqual(['mod_server', 'mod_unknown']);
  });
});
