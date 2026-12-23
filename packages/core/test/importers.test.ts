import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  compareVersionNumbers,
  compareNeoForgeVersions,
  getBundledPackFormat,
  inspectImportBytes,
  isNeoForgePrerelease,
  neoforgeVersionToMc,
  primaryHash,
  ResourceLibrary,
  satisfiesMavenRange,
  satisfiesSemverRange,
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

function fabricMod(info: Record<string, unknown>): Buffer {
  return makeZip({
    'fabric.mod.json': JSON.stringify({ schemaVersion: 1, id: 'demo_mod', version: '1.2.3', name: 'Demo Mod', ...info }),
    'demo.class': 'fake',
  });
}

function tomlMod(fileName: string, toml: string): Buffer {
  return makeZip({ [fileName]: toml, 'mod.class': 'fake' });
}

const FABRIC_TARGET = { minecraft: '1.21.11', loader: { type: 'fabric' as const, version: '0.18.1' } };

describe('版本约束（semver / Maven）', () => {
  it('semver 范围：*、比较符、多段 AND、|| OR、范围段与 x 通配', () => {
    expect(satisfiesSemverRange('1.21.11', '*')).toBe(true);
    expect(satisfiesSemverRange('1.21.11', '>=1.21 <1.22')).toBe(true);
    expect(satisfiesSemverRange('1.22.0', '>=1.21 <1.22')).toBe(false);
    expect(satisfiesSemverRange('1.20.4', '>=1.20.1 <1.21 || >=1.21.5')).toBe(true);
    expect(satisfiesSemverRange('1.21.2', '>=1.20.1 <1.21 || >=1.21.5')).toBe(false);
    expect(satisfiesSemverRange('0.18.1', '>=0.16.0')).toBe(true);
    expect(satisfiesSemverRange('0.15.9', '>=0.16.0')).toBe(false);
    expect(satisfiesSemverRange('1.21.11', '1.21.x')).toBe(true);
    expect(satisfiesSemverRange('1.21.11', '1.20.x')).toBe(false);
    expect(satisfiesSemverRange('1.2.3', '~1.2.0')).toBe(true);
    expect(satisfiesSemverRange('1.3.0', '~1.2.0')).toBe(false);
    expect(satisfiesSemverRange('1.4.0', '^1.2.0')).toBe(true);
    expect(satisfiesSemverRange('2.0.0', '^1.2.0')).toBe(false);
    expect(satisfiesSemverRange('1.21.11', '1.20 - 1.22')).toBe(true);
    expect(satisfiesSemverRange('1.23.0', '1.20 - 1.22')).toBe(false);
    expect(satisfiesSemverRange('1.21.11', undefined)).toBe(true);
  });

  it('Maven 范围：[a,b)、[a,)、多段逗号、无括号软约束与精确版本', () => {
    expect(satisfiesMavenRange('1.21.11', '[1.20.1,1.22)')).toBe(true);
    expect(satisfiesMavenRange('1.22.0', '[1.20.1,1.22)')).toBe(false);
    expect(satisfiesMavenRange('21.11.48', '[21.11,)')).toBe(true);
    expect(satisfiesMavenRange('21.10.0', '[21.11,)')).toBe(false);
    expect(satisfiesMavenRange('1.20.5', '[1.20,1.21),[1.22,)')).toBe(true);
    expect(satisfiesMavenRange('1.21.0', '[1.20,1.21),[1.22,)')).toBe(false);
    expect(satisfiesMavenRange('1.21.11', '[1.21.11]')).toBe(true);
    expect(satisfiesMavenRange('1.21.10', '[1.21.11]')).toBe(false);
    expect(satisfiesMavenRange('61.2.6', '(60,62)')).toBe(true);
    // 无括号 = Maven 软约束，恒通过
    expect(satisfiesMavenRange('1.0.0', '1.2.3')).toBe(true);
    expect(satisfiesMavenRange('anything', '')).toBe(true);
  });

  it('版本比较能正确处理 1.20.10 > 1.20.2 与预发布后缀', () => {
    expect(compareVersionNumbers('1.20.10', '1.20.2')).toBeGreaterThan(0);
    expect(compareVersionNumbers('1.21.11', '1.21.11')).toBe(0);
  });
});

describe('NeoForge 版本映射', () => {
  it('旧方案 21.11.48 → 1.21.11、20.4.x → 1.20.4；新方案前缀匹配已知 MC 版本并消歧', () => {
    expect(neoforgeVersionToMc('21.11.48', new Set(['1.21.11', '1.21.1']))).toBe('1.21.11');
    expect(neoforgeVersionToMc('20.4.237', new Set(['1.20.4', '1.20.6']))).toBe('1.20.4');
    expect(neoforgeVersionToMc('26.4.1.5-beta', new Set(['26.4.1', '26.4', '1.21.11']))).toBe('26.4.1');
    expect(neoforgeVersionToMc('26.1.2.3', new Set(['26.1', '26.1.2']))).toBe('26.1.2');
    expect(neoforgeVersionToMc('26.1.0.1', new Set(['26.1', '26.1.2']))).toBe('26.1');
    expect(neoforgeVersionToMc('99.1.2', new Set(['1.20.1']))).toBeNull();
  });

  it('预发布识别与排序（稳定优先）', () => {
    expect(isNeoForgePrerelease('26.4.1.5-beta')).toBe(true);
    expect(isNeoForgePrerelease('21.11.48')).toBe(false);
    expect(compareNeoForgeVersions('21.11.48', '21.11.47')).toBeGreaterThan(0);
    expect(compareNeoForgeVersions('21.11.48', '26.4.1.5-beta')).toBeLessThan(0);
  });
});

describe('本地模组 / 资源包导入检查', () => {
  it('Fabric 模组：匹配 MC 与加载器时兼容', () => {
    const bytes = fabricMod({ depends: { minecraft: '>=1.21 <1.22', fabricloader: '>=0.16.0' } });
    const ok = inspectImportBytes(bytes, 'demo-1.2.3.jar', 'mod', FABRIC_TARGET);
    expect(ok.recognized).toBe(true);
    expect(ok.format).toBe('fabric');
    expect(ok.modId).toBe('demo_mod');
    expect(ok.version).toBe('1.2.3');
    expect(ok.compatible).toBe(true);
    expect(ok.reasons).toEqual([]);
  });

  it('Fabric 模组：MC 或加载器版本不匹配时不兼容并给出原因', () => {
    const bytes = fabricMod({ depends: { minecraft: '>=1.21 <1.22', fabricloader: '>=0.18.0' } });
    const wrongMc = inspectImportBytes(bytes, 'demo.jar', 'mod', { minecraft: '1.20.4', loader: { type: 'fabric', version: '0.18.1' } });
    expect(wrongMc.compatible).toBe(false);
    expect(wrongMc.reasons.join('\n')).toMatch(/1\.21/);
    const wrongLoader = inspectImportBytes(bytes, 'demo.jar', 'mod', { minecraft: '1.21.11', loader: { type: 'fabric', version: '0.17.0' } });
    expect(wrongLoader.compatible).toBe(false);
    expect(wrongLoader.reasons.join('\n')).toMatch(/0\.18/);
  });

  it('Fabric 模组不能用于原版或 Forge / NeoForge 配置', () => {
    const bytes = fabricMod({ depends: { minecraft: '1.21.11' } });
    const vanilla = inspectImportBytes(bytes, 'demo.jar', 'mod', { minecraft: '1.21.11', loader: { type: 'vanilla' } });
    expect(vanilla.compatible).toBe(false);
    const forge = inspectImportBytes(bytes, 'demo.jar', 'mod', { minecraft: '1.21.11', loader: { type: 'forge', version: '61.2.6' } });
    expect(forge.compatible).toBe(false);
  });

  it('Forge 模组：mods.toml 依赖 forge 与 minecraft 范围', () => {
    const toml = `modLoader="javafml"
loaderVersion="[61,)"
license="MIT"
[[mods]]
modId="forgeonly"
version="1.0.0"
displayName="Forge Only Mod"
[[dependencies.forgeonly]]
modId="forge"
mandatory=true
versionRange="[61,)"
ordering="NONE"
side="BOTH"
[[dependencies.forgeonly]]
modId="minecraft"
mandatory=true
versionRange="[1.21.11,1.22)"
ordering="NONE"
side="BOTH"
`;
    const bytes = tomlMod('META-INF/mods.toml', toml);
    const ok = inspectImportBytes(bytes, 'forgeonly-1.0.0.jar', 'mod', { minecraft: '1.21.11', loader: { type: 'forge', version: '61.2.6' } });
    expect(ok.recognized).toBe(true);
    expect(ok.modId).toBe('forgeonly');
    expect(ok.version).toBe('1.0.0');
    expect(ok.loaders).toContain('forge');
    expect(ok.compatible).toBe(true);

    const wrongMc = inspectImportBytes(bytes, 'forgeonly.jar', 'mod', { minecraft: '1.20.1', loader: { type: 'forge', version: '61.2.6' } });
    expect(wrongMc.compatible).toBe(false);
    const wrongLoader = inspectImportBytes(bytes, 'forgeonly.jar', 'mod', { minecraft: '1.21.11', loader: { type: 'forge', version: '60.1.0' } });
    expect(wrongLoader.compatible).toBe(false);
    const neo = inspectImportBytes(bytes, 'forgeonly.jar', 'mod', { minecraft: '1.21.11', loader: { type: 'neoforge', version: '21.11.48' } });
    expect(neo.compatible).toBe(false);
  });

  it('NeoForge 模组：META-INF/neoforge.mods.toml 与 neoforge 依赖', () => {
    const toml = `modLoader="javafml"
loaderVersion="[4,)"
license="MIT"
[[mods]]
modId="neodemo"
version="2.0.0"
displayName="Neo Demo"
[[dependencies.neodemo]]
modId="neoforge"
mandatory=true
versionRange="[21.11,)"
ordering="NONE"
side="BOTH"
[[dependencies.neodemo]]
modId="minecraft"
mandatory=true
versionRange="[1.21.11,1.22)"
ordering="NONE"
side="BOTH"
`;
    const bytes = tomlMod('META-INF/neoforge.mods.toml', toml);
    const ok = inspectImportBytes(bytes, 'neodemo.jar', 'mod', { minecraft: '1.21.11', loader: { type: 'neoforge', version: '21.11.48' } });
    expect(ok.modId).toBe('neodemo');
    expect(ok.loaders).toContain('neoforge');
    expect(ok.compatible).toBe(true);
    const forge = inspectImportBytes(bytes, 'neodemo.jar', 'mod', { minecraft: '1.21.11', loader: { type: 'forge', version: '61.2.6' } });
    expect(forge.compatible).toBe(false);
    const oldNeo = inspectImportBytes(bytes, 'neodemo.jar', 'mod', { minecraft: '1.20.4', loader: { type: 'neoforge', version: '20.4.237' } });
    expect(oldNeo.compatible).toBe(false);
  });

  it('旧版 mcmod.info 精确比较 mcversion', () => {
    const bytes = makeZip({
      'mcmod.info': JSON.stringify([{ modid: 'oldmod', name: 'Old Mod', version: '1.0', mcversion: '1.12.2' }]),
    });
    const ok = inspectImportBytes(bytes, 'oldmod.jar', 'mod', { minecraft: '1.12.2', loader: { type: 'forge', version: '14.23.5.2860' } });
    expect(ok.modId).toBe('oldmod');
    expect(ok.compatible).toBe(true);
    const bad = inspectImportBytes(bytes, 'oldmod.jar', 'mod', { minecraft: '1.20.1', loader: { type: 'forge', version: '47.2.0' } });
    expect(bad.compatible).toBe(false);
  });

  it('无法识别的文件不视为兼容', () => {
    const bytes = makeZip({ 'readme.txt': 'not a mod' });
    const result = inspectImportBytes(bytes, 'random.jar', 'mod', FABRIC_TARGET);
    expect(result.recognized).toBe(false);
    expect(result.compatible).toBe(false);
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  it('资源包：pack_format、supported_formats 与内置格式表', () => {
    const bytes = makeZip({ 'pack.mcmeta': JSON.stringify({ pack: { pack_format: 64, description: 'Demo RP' } }) });
    const formats = { '1.21.8': 64, '26.4.1': 104, '1.20.1': 15 };
    const ok = inspectImportBytes(bytes, 'demo.zip', 'resourcepack', { minecraft: '1.21.8', loader: { type: 'vanilla' } }, formats);
    expect(ok.kind).toBe('resourcepack');
    expect(ok.format).toBe('resourcepack');
    expect(ok.packFormat).toBe(64);
    expect(ok.compatible).toBe(true);
    const bad = inspectImportBytes(bytes, 'demo.zip', 'resourcepack', { minecraft: '26.4.1', loader: { type: 'fabric', version: '0.18.1' } }, formats);
    expect(bad.compatible).toBe(false);
    expect(bad.reasons.join('\n')).toMatch(/64/);

    const ranged = makeZip({ 'pack.mcmeta': JSON.stringify({ pack: { pack_format: 64, supported_formats: [15, 64], description: 'Ranged' } }) });
    const rangeOk = inspectImportBytes(ranged, 'ranged.zip', 'resourcepack', { minecraft: '1.20.1', loader: { type: 'vanilla' } }, formats);
    expect(rangeOk.supportedFormats).toEqual({ min: 15, max: 64 });
    expect(rangeOk.compatible).toBe(true);
  });

  it('内置资源包格式表包含关键版本', () => {
    expect(getBundledPackFormat('26.4.1')).toBe(104);
    expect(getBundledPackFormat('1.21.11')).toBe(75);
    expect(getBundledPackFormat('1.20.1')).toBe(15);
    expect(getBundledPackFormat('26.1.2')).toBeGreaterThan(0);
  });
});

describe('ServerManager：新类型实例、删除与模组', () => {
  let tmpRoot = '';

  beforeEach(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-server-mods-'));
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
          if (req.source === 'local' && req.local) {
            return {
              source: 'local',
              project: req.project,
              projectId: req.local.sha1,
              title: req.title ?? req.local.filename,
              versionId: req.local.sha1,
              versionNumber: req.local.version ?? 'local',
              versionType: 'unknown',
              filename: req.local.filename,
              url: '',
              sha1: req.local.sha1,
              size: req.local.size,
              mode: 'pinned',
              local: req.local,
            };
          }
          return {
            source: 'modrinth',
            project: req.project,
            projectId: req.projectId ?? 'P',
            title: req.title ?? req.project,
            versionId: 'v1',
            versionNumber: '1.0.0',
            versionType: 'release',
            filename: `${req.project}-1.0.0.jar`,
            url: 'https://cdn.example.invalid/mod.jar',
            sha1: 'b'.repeat(40),
            size: 10,
            mode: 'auto',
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
    await fsp.writeFile(path.join(dir, 'eula.txt'), 'eula=false\n');
  }

  it('兼容旧 v1 server.json 读取，并根据类型生成启动提示', async () => {
    const { manager } = makeManager();
    const dir = path.join(tmpRoot, 'servers', 'legacy');
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(
      path.join(dir, 'server.json'),
      JSON.stringify({
        formatVersion: 1,
        id: 'legacy',
        name: 'Legacy Paper',
        type: 'paper',
        minecraft: '1.21.11',
        build: '133',
        jar: { filename: 'paper-1.21.11-133.jar', url: 'https://example.invalid/paper.jar' },
        hashes: { primary: 'c'.repeat(64), algo: 'sha256' },
        eulaAcceptedAt: null,
        createdAt: new Date().toISOString(),
      }),
    );
    const details = await manager.get('legacy');
    expect(details.launch).toEqual({ kind: 'jar', jarFile: 'paper-1.21.11-133.jar' });
    expect(details.mods).toEqual([]);
    expect(manager.launchHint(details, 2048)).toContain('paper-1.21.11-133.jar nogui');

    const argsDetails = {
      ...details,
      type: 'forge' as const,
      launch: {
        kind: 'args' as const,
        winArgsFile: 'libraries/net/minecraftforge/forge/1.21.11-61.2.6/win_args.txt',
        unixArgsFile: 'libraries/net/minecraftforge/forge/1.21.11-61.2.6/unix_args.txt',
        shimJar: 'forge-1.21.11-61.2.6-shim.jar',
      },
    };
    const hint = manager.launchHint(argsDetails, 4096);
    expect(hint).toContain('@user_jvm_args.txt');
    expect(hint).toContain(process.platform === 'win32' ? 'win_args.txt' : 'unix_args.txt');
    expect(hint).toContain('nogui');
  });

  it('删除服务端必须显式确认；只删除实例目录，不动资源库对象', async () => {
    const { manager, library } = makeManager();
    await seedFabricServer(manager);
    const modBytes = Buffer.from('fake-fabric-mod-bytes');
    const casHash = await library.addBuffer(modBytes, { kind: 'mod', name: 'demo.jar', source: 'local' });
    await library.saveIndex();

    await expect(manager.deleteServer('fab-server', {})).rejects.toMatchObject({ code: 'DELETE_CONFIRMATION_REQUIRED' });
    expect(await fsp.stat(path.join(tmpRoot, 'servers', 'fab-server'))).toBeTruthy();

    const result = await manager.deleteServer('fab-server', { confirmed: true });
    expect(result.id).toBe('fab-server');
    await expect(fsp.access(path.join(tmpRoot, 'servers', 'fab-server'))).rejects.toThrow();
    expect(await library.hasObject(casHash)).toBe(true);
  });

  it('Paper 等服务端类型添加模组给出可读错误（SERVER_NO_MODS）', async () => {
    const { manager } = makeManager();
    const dir = path.join(tmpRoot, 'servers', 'paper-srv');
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(
      path.join(dir, 'server.json'),
      JSON.stringify({
        formatVersion: 2,
        id: 'paper-srv',
        name: 'Paper',
        type: 'paper',
        minecraft: '1.21.11',
        build: '133',
        launch: { kind: 'jar', jarFile: 'paper.jar' },
        mods: [],
        lockedMods: [],
        eulaAcceptedAt: null,
        createdAt: new Date().toISOString(),
      }),
    );
    await expect(manager.addServerMod('paper-srv', { source: 'modrinth', project: 'lithium' })).rejects.toMatchObject({ code: 'SERVER_NO_MODS' });
    await expect(manager.inspectServerMod('paper-srv', path.join(tmpRoot, 'demo.jar'))).rejects.toMatchObject({ code: 'SERVER_NO_MODS' });
  });

  it('Fabric 服务端本地模组导入：兼容导入、拒绝不兼容、强制导入、移除时清理文件', async () => {
    const { manager } = makeManager();
    await seedFabricServer(manager);
    await manager.acceptEula('fab-server', { confirmed: true });

    const goodJar = path.join(tmpRoot, 'demo-1.2.3.jar');
    await fsp.writeFile(goodJar, fabricMod({ depends: { minecraft: '>=1.21 <1.22', fabricloader: '>=0.16.0' } }));
    const preview = await manager.inspectServerMod('fab-server', goodJar);
    expect(preview.compatible).toBe(true);

    const afterImport = await manager.importServerMod('fab-server', goodJar);
    expect(afterImport.server.mods).toHaveLength(1);
    expect(afterImport.server.mods[0]!.source).toBe('local');
    expect(afterImport.server.lockedMods).toHaveLength(1);
    const modsDir = path.join(tmpRoot, 'servers', 'fab-server', 'mods');
    expect(await fsp.readFile(path.join(modsDir, 'demo-1.2.3.jar'))).toEqual(await fsp.readFile(goodJar));
    const cas = primaryHash({ sha1: afterImport.inspection.sha1 })!;
    expect(await new ResourceLibrary(tmpRoot).hasObject(cas.hash)).toBe(true);

    // 不兼容：未强制时拒绝，且不改变列表
    const badJar = path.join(tmpRoot, 'demo-newer.jar');
    await fsp.writeFile(badJar, fabricMod({ id: 'demo_mod_v2', name: 'Demo Mod 2', depends: { minecraft: '>=1.22 <1.23' } }));
    await expect(manager.importServerMod('fab-server', badJar)).rejects.toMatchObject({ code: 'IMPORT_INCOMPATIBLE' });
    expect((await manager.get('fab-server')).mods).toHaveLength(1);

    // 强制导入：记录 allowIncompatible 与原因
    const forced = await manager.importServerMod('fab-server', badJar, { force: true });
    expect(forced.server.mods).toHaveLength(2);
    expect(forced.server.mods[1]!.local?.allowIncompatible).toBe(true);
    expect((forced.server.mods[1]!.local?.reasons ?? []).length).toBeGreaterThan(0);
    expect(await fsp.readdir(modsDir)).toContain('demo-newer.jar');

    // 移除第一个模组：对应文件被清理，第二个保留
    const afterRemove = await manager.removeServerMod('fab-server', 0);
    expect(afterRemove.mods).toHaveLength(1);
    const files = await fsp.readdir(modsDir);
    expect(files).not.toContain('demo-1.2.3.jar');

    // 重复添加同一本地文件给出可读错误
    await expect(manager.importServerMod('fab-server', badJar, { force: true })).rejects.toMatchObject({ code: 'DUPLICATE_REQUIREMENT' });
  });
});
