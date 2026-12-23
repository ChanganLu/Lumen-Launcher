import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  inspectImportBytes,
  inspectImportMetadata,
  modSideFromFabricEnvironment,
  modSideFromModrinth,
  modSideLabel,
  pickLibraryFileName,
  ResourceLibrary,
  ServerManager,
  ServerProviders,
  type ProfileResolver,
} from '../src/index';
import type { LockedModFile, Requirement } from '../src/profile/schema';

function makeZip(files: Record<string, string>): Buffer {
  const entries: Record<string, Uint8Array> = {};
  for (const [name, content] of Object.entries(files)) entries[name] = strToU8(content);
  return Buffer.from(zipSync(entries));
}

function fabricMod(info: Record<string, unknown>, id = 'demo_mod'): Buffer {
  return makeZip({
    'fabric.mod.json': JSON.stringify({ schemaVersion: 1, id, version: '1.2.3', name: `Demo ${id}`, ...info }),
    'demo.class': 'fake',
  });
}

describe('模组适用侧（客户端 / 服务端 / 双端 / 未知）', () => {
  it('Modrinth client_side / server_side 映射', () => {
    expect(modSideFromModrinth({ client_side: 'required', server_side: 'required' })).toBe('both');
    expect(modSideFromModrinth({ client_side: 'required', server_side: 'unsupported' })).toBe('client');
    expect(modSideFromModrinth({ client_side: 'optional', server_side: 'unsupported' })).toBe('client');
    expect(modSideFromModrinth({ client_side: 'unsupported', server_side: 'required' })).toBe('server');
    expect(modSideFromModrinth({ client_side: 'unsupported', server_side: 'optional' })).toBe('server');
    expect(modSideFromModrinth({ client_side: 'unsupported', server_side: 'unsupported' })).toBe('unknown');
    expect(modSideFromModrinth({})).toBe('unknown');
  });

  it('Fabric environment 映射与标签', () => {
    expect(modSideFromFabricEnvironment('client')).toBe('client');
    expect(modSideFromFabricEnvironment('server')).toBe('server');
    expect(modSideFromFabricEnvironment('*')).toBe('both');
    expect(modSideFromFabricEnvironment(undefined)).toBe('both');
    expect(modSideFromFabricEnvironment('weird')).toBe('both');
    expect(modSideLabel('client')).toBe('仅客户端');
    expect(modSideLabel('server')).toBe('仅服务端');
    expect(modSideLabel('both')).toBe('客户端 + 服务端');
    expect(modSideLabel('unknown')).toBe('未知');
    expect(modSideLabel(undefined)).toBe('未知');
  });

  it('Fabric 模组检查记录 side；元数据读取不做兼容性检查', () => {
    const clientMod = fabricMod({ environment: 'client', depends: { minecraft: '>=1.21 <1.22' } });
    const serverMod = fabricMod({ environment: 'server', depends: { minecraft: '>=1.21 <1.22' } }, 'srv_mod');
    const bothMod = fabricMod({ depends: { minecraft: '>=1.21 <1.22' } }, 'both_mod');

    const clientInspect = inspectImportBytes(clientMod, 'client.jar', 'mod', {
      minecraft: '1.21.11',
      loader: { type: 'fabric', version: '0.18.1' },
      environment: 'client',
    });
    expect(clientInspect.side).toBe('client');
    expect(clientInspect.compatible).toBe(true);

    const serverInspect = inspectImportBytes(serverMod, 'server.jar', 'mod', {
      minecraft: '1.21.11',
      loader: { type: 'fabric', version: '0.18.1' },
      environment: 'server',
    });
    expect(serverInspect.side).toBe('server');
    expect(serverInspect.compatible).toBe(true);

    const meta = inspectImportMetadata(clientMod, 'client.jar', 'mod');
    expect(meta.recognized).toBe(true);
    expect(meta.side).toBe('client');
    expect(meta.modId).toBe('demo_mod');
    expect(meta.compatible).toBe(true);
    expect(meta.checkSkipped).toBe(true);
    expect(meta.reasons).toEqual([]);

    expect(inspectImportMetadata(bothMod, 'both.jar', 'mod').side).toBe('both');
  });

  it('适用侧不匹配会作为导入检查的不兼容原因（允许强制导入）', () => {
    const clientMod = fabricMod({ environment: 'client', depends: { minecraft: '>=1.21 <1.22' } });
    const onServer = inspectImportBytes(clientMod, 'client.jar', 'mod', {
      minecraft: '1.21.11',
      loader: { type: 'fabric', version: '0.18.1' },
      environment: 'server',
    });
    expect(onServer.compatible).toBe(false);
    expect(onServer.reasons.join('\n')).toMatch(/仅适用于客户端/);

    const serverMod = fabricMod({ environment: 'server', depends: { minecraft: '>=1.21 <1.22' } }, 'srv_mod');
    const onClient = inspectImportBytes(serverMod, 'server.jar', 'mod', {
      minecraft: '1.21.11',
      loader: { type: 'fabric', version: '0.18.1' },
    });
    expect(onClient.compatible).toBe(false);
    expect(onClient.reasons.join('\n')).toMatch(/仅适用于服务端/);
    const onServer2 = inspectImportBytes(serverMod, 'server.jar', 'mod', {
      minecraft: '1.21.11',
      loader: { type: 'fabric', version: '0.18.1' },
      environment: 'server',
    });
    expect(onServer2.compatible).toBe(true);
  });

  it('旧版 mcmod.info 的 clientSideOnly / serverSideOnly 标记', () => {
    const legacy = makeZip({
      'mcmod.info': JSON.stringify([{ modid: 'oldclient', name: 'Old Client', version: '1.0', mcversion: '1.12.2', clientSideOnly: true }]),
    });
    const meta = inspectImportMetadata(legacy, 'old.jar', 'mod');
    expect(meta.format).toBe('forge');
    expect(meta.side).toBe('client');
    const legacyServer = makeZip({
      'mcmod.info': JSON.stringify([{ modid: 'oldserver', name: 'Old Server', version: '1.0', mcversion: '1.12.2', serverSideOnly: true }]),
    });
    expect(inspectImportMetadata(legacyServer, 'old2.jar', 'mod').side).toBe('server');
    const legacyPlain = makeZip({
      'mcmod.info': JSON.stringify([{ modid: 'oldplain', name: 'Old Plain', version: '1.0', mcversion: '1.12.2' }]),
    });
    expect(inspectImportMetadata(legacyPlain, 'old3.jar', 'mod').side).toBe('unknown');
    // Forge mods.toml 无标准侧标记：默认未知
    const toml = `modLoader="javafml"\nloaderVersion="[61,)"\nlicense="MIT"\n[[mods]]\nmodId="forgeonly"\nversion="1.0.0"\n`;
    expect(inspectImportMetadata(makeZip({ 'META-INF/mods.toml': toml }), 'f.jar', 'mod').side).toBe('unknown');
  });

  it('资源库文件名选择（标题 → modId-版本.jar；保留已有文件名）', () => {
    const inspection = inspectImportMetadata(fabricMod({ version: '1.2.3' }, 'demo_mod'), 'demo.jar', 'mod');
    expect(pickLibraryFileName({ name: 'demo.jar' }, inspection)).toBe('demo.jar');
    expect(pickLibraryFileName({ name: 'Demo Mod', modId: 'demo_mod', version: '1.2.3' }, inspection)).toBe('demo_mod-1.2.3.jar');
    expect(pickLibraryFileName({ name: 'Demo Mod' }, inspection)).toBe('demo_mod-1.2.3.jar');
    const rp = inspectImportMetadata(makeZip({ 'pack.mcmeta': JSON.stringify({ pack: { pack_format: 64 } }) }), 'x.zip', 'resourcepack');
    expect(pickLibraryFileName({ name: 'Faithful Pack' }, rp)).toBe('Faithful_Pack.zip');
    expect(pickLibraryFileName({ name: 'faithful.zip' }, rp)).toBe('faithful.zip');
  });

  it('资源库对象元数据 side/modId/version/format 被保存且后续登记不覆盖已有字段', async () => {
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-libmeta-'));
    try {
      const library = new ResourceLibrary(tmp);
      const bytes = fabricMod({ environment: 'client', version: '2.0.0' }, 'meta_mod');
      const hash = await library.addBuffer(bytes, { kind: 'mod', name: 'meta.jar', source: 'local', side: 'client', modId: 'meta_mod', version: '2.0.0', format: 'fabric' });
      await library.saveIndex();

      // 后续登记（例如安装器只传 name/source/url）不应抹掉 side/modId/version/format
      await library.registerObject({ hash, algo: 'sha1', size: bytes.byteLength, kind: 'mod', name: 'Meta Mod', source: 'modrinth', url: 'https://example.invalid/meta.jar' });
      await library.saveIndex();

      const reloaded = new ResourceLibrary(tmp);
      const index = await reloaded.loadIndex();
      const meta = index.objects[hash]!;
      expect(meta.side).toBe('client');
      expect(meta.modId).toBe('meta_mod');
      expect(meta.version).toBe('2.0.0');
      expect(meta.format).toBe('fabric');
      expect(meta.name).toBe('Meta Mod');

      // 显式提供新值时可更新
      await reloaded.registerObject({ ...meta, side: 'both' });
      expect((await reloaded.loadIndex()).objects[hash]!.side).toBe('both');
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });
});

describe('服务端从资源库导入模组', () => {
  let tmpRoot = '';

  beforeEach(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-server-libmod-'));
  });

  afterEach(async () => {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  });

  function makeManager() {
    const library = new ResourceLibrary(tmpRoot);
    const providers = new ServerProviders({ http: {} as never, mojang: {} as never });
    const fakeResolver = {
      resolveModRequirements: async (requirements: Requirement[]): Promise<LockedModFile[]> =>
        requirements.map((req) => {
          const local = req.local!;
          return {
            source: 'local',
            project: req.project,
            projectId: local.sha1,
            title: req.title ?? local.filename,
            versionId: local.sha1,
            versionNumber: local.version ?? 'local',
            versionType: 'unknown',
            filename: local.filename,
            url: '',
            sha1: local.sha1,
            size: local.size,
            mode: 'pinned',
            local,
            side: local.side,
          };
        }),
    } as unknown as ProfileResolver;
    const manager = new ServerManager({
      dataDir: tmpRoot,
      library,
      providers,
      getDownloader: () => {
        throw new Error('测试中不应触发下载器');
      },
      resolveUrls: (url) => [url],
      resolver: fakeResolver,
    });
    return { manager, library };
  }

  async function seedFabricServer(manager: ServerManager): Promise<void> {
    const dir = path.join(tmpRoot, 'servers', 'fab-server');
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(
      path.join(dir, 'server.json'),
      JSON.stringify({
        formatVersion: 2,
        id: 'fab-server',
        name: 'Fabric Server',
        type: 'fabric',
        minecraft: '1.21.11',
        build: '0.18.1',
        loaderVersion: '0.18.1',
        javaMajor: 21,
        launch: { kind: 'jar', jarFile: 'fabric-server-launch.jar' },
        mods: [],
        lockedMods: [],
        eulaAcceptedAt: null,
        createdAt: new Date().toISOString(),
      }),
    );
  }

  it('从资源库导入兼容模组：补全 side 元数据、写入 mods/、记录本地条目与适用侧', async () => {
    const { manager, library } = makeManager();
    await seedFabricServer(manager);
    // 模拟远程下载入库的模组：name 是标题、未记录 side/modId/version/format
    const bytes = fabricMod({ environment: 'client', version: '1.5.0', depends: { minecraft: '>=1.21 <1.22' } }, 'lib_mod');
    const hash = await library.addBuffer(bytes, { kind: 'mod', name: 'Lib Mod', source: 'modrinth' });
    await library.saveIndex();

    // 仅客户端模组导入服务端：默认拒绝并给出适用侧原因
    const inspection = await manager.inspectServerLibraryMod('fab-server', hash);
    expect(inspection.recognized).toBe(true);
    expect(inspection.side).toBe('client');
    expect(inspection.compatible).toBe(false);
    expect(inspection.reasons.join('\n')).toMatch(/仅适用于客户端/);
    expect(inspection.filename).toBe('lib_mod-1.5.0.jar');
    // 检查过程补全了资源库元数据
    const meta = (await library.loadIndex()).objects[hash]!;
    expect(meta.side).toBe('client');
    expect(meta.modId).toBe('lib_mod');
    expect(meta.version).toBe('1.5.0');
    expect(meta.format).toBe('fabric');

    await expect(manager.importServerLibraryMod('fab-server', hash)).rejects.toMatchObject({ code: 'IMPORT_INCOMPATIBLE' });
    expect((await manager.get('fab-server')).mods).toHaveLength(0);

    const forced = await manager.importServerLibraryMod('fab-server', hash, { force: true });
    expect(forced.server.mods).toHaveLength(1);
    expect(forced.server.mods[0]!.source).toBe('local');
    expect(forced.server.mods[0]!.local?.side).toBe('client');
    expect(forced.server.mods[0]!.local?.allowIncompatible).toBe(true);
    expect(forced.server.mods[0]!.local?.filename).toBe('lib_mod-1.5.0.jar');
    const modsDir = path.join(tmpRoot, 'servers', 'fab-server', 'mods');
    expect(await fsp.readFile(path.join(modsDir, 'lib_mod-1.5.0.jar'))).toEqual(bytes);

    // 重复导入同一模组（同 modId）被拒绝
    await expect(manager.importServerLibraryMod('fab-server', hash, { force: true })).rejects.toMatchObject({ code: 'DUPLICATE_REQUIREMENT' });
  });

  it('双端模组可直接从资源库导入服务端；资源库哈希不存在或类型不符给出可读错误', async () => {
    const { manager, library } = makeManager();
    await seedFabricServer(manager);
    const bytes = fabricMod({ depends: { minecraft: '>=1.21 <1.22' } }, 'both_mod');
    const hash = await library.addBuffer(bytes, { kind: 'mod', name: 'both-mod.jar', source: 'local', side: 'both', modId: 'both_mod', version: '1.0.0', format: 'fabric' });
    const rpHash = await library.addBuffer(makeZip({ 'pack.mcmeta': JSON.stringify({ pack: { pack_format: 64 } }) }), {
      kind: 'resourcepack',
      name: 'pack.zip',
      source: 'local',
    });
    await library.saveIndex();

    const inspection = await manager.inspectServerLibraryMod('fab-server', hash);
    expect(inspection.compatible).toBe(true);
    expect(inspection.side).toBe('both');
    const result = await manager.importServerLibraryMod('fab-server', hash);
    expect(result.server.lockedMods[0]!.filename).toBe('both-mod.jar');
    expect(result.server.mods[0]!.local?.side).toBe('both');

    await expect(manager.inspectServerLibraryMod('fab-server', '0'.repeat(40))).rejects.toMatchObject({ code: 'LIBRARY_OBJECT_NOT_FOUND' });
    await expect(manager.inspectServerLibraryMod('fab-server', rpHash)).rejects.toMatchObject({ code: 'LIBRARY_KIND_MISMATCH' });
  });
});
