import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LauncherContext, normalizeProfile, silentLogger } from '../src/index';

async function writeWorldFiles(dir: string, marker: string): Promise<void> {
  await fsp.mkdir(path.join(dir, 'region'), { recursive: true });
  await fsp.writeFile(path.join(dir, 'level.dat'), `level:${marker}`);
  await fsp.writeFile(path.join(dir, 'region', 'r.0.0.mca'), `region:${marker}`);
}

describe('资源库世界管理（只记录路径引用；目标发起复制）', () => {
  let dataDir = '';
  let ctx: LauncherContext;

  beforeEach(async () => {
    dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-worlds-'));
    ctx = await LauncherContext.open({ dataDir, fetchImpl: async () => Promise.reject(new Error('no network')), logger: silentLogger });
    for (const [id, name] of [
      ['pa', 'Alpha'],
      ['pb', 'Beta'],
    ] as const) {
      const profile = normalizeProfile(
        { id, name, minecraft: '26.4.1', loader: { type: 'fabric', version: '0.20.1' }, mods: [], resourcepacks: [] },
        { id },
      );
      await ctx.profiles.save(profile);
    }
    await writeWorldFiles(path.join(dataDir, 'instances', 'pa', 'saves', 'WorldA'), 'from-alpha');
    // 服务端实例与主世界（level-name=world）
    const srvDir = path.join(dataDir, 'servers', 'srv1');
    await fsp.mkdir(srvDir, { recursive: true });
    await fsp.writeFile(path.join(srvDir, 'server.properties'), 'server-port=25565\nlevel-name=world\n');
    await fsp.writeFile(path.join(srvDir, 'eula.txt'), 'eula=false\n');
    await fsp.writeFile(
      path.join(srvDir, 'server.json'),
      JSON.stringify({
        formatVersion: 2,
        id: 'srv1',
        name: 'Server One',
        type: 'fabric',
        minecraft: '26.4.1',
        build: '0.20.1',
        loaderVersion: '0.20.1',
        javaMajor: 25,
        launch: { kind: 'jar', jarFile: 'fabric-server-launch.jar' },
        mods: [],
        lockedMods: [],
        eulaAcceptedAt: null,
        createdAt: new Date().toISOString(),
      }),
    );
    await writeWorldFiles(path.join(srvDir, 'world'), 'from-server');
  });

  afterEach(async () => {
    await fsp.rm(dataDir, { recursive: true, force: true });
  });

  it('扫描只登记路径引用到 library/worlds.json，不复制世界文件进资源库', async () => {
    const scan = await ctx.scanWorlds();
    expect(scan.scanned).toBe(2);
    expect(scan.added).toBe(2);
    expect(scan.updated).toBe(0);
    const profileWorld = scan.worlds.find((w) => w.sourceId === 'pa')!;
    expect(profileWorld.name).toBe('WorldA');
    expect(profileWorld.sourceKind).toBe('profile');
    expect(profileWorld.available).toBe(true);
    expect(profileWorld.resolvedPath).toBe(path.join(dataDir, 'instances', 'pa', 'saves', 'WorldA'));
    expect(profileWorld.relativePath).toBe('saves/WorldA');
    expect(profileWorld.mcVersion).toBe('26.4.1');
    const serverWorld = scan.worlds.find((w) => w.sourceKind === 'server')!;
    expect(serverWorld.sourceId).toBe('srv1');
    expect(serverWorld.relativePath).toBe('world');
    expect(serverWorld.resolvedPath).toBe(path.join(dataDir, 'servers', 'srv1', 'world'));

    const worldsJson = path.join(dataDir, 'library', 'worlds.json');
    const stored = JSON.parse(await fsp.readFile(worldsJson, 'utf8')) as { worlds: { id: string; lastPath?: string }[] };
    expect(stored.worlds).toHaveLength(2);
    expect(stored.worlds[0]!.lastPath).toContain('WorldA');
    // 资源库中只有 worlds.json 记录与普通库文件，不复制世界本体（不出现 level.dat）
    const libraryEntries = await fsp.readdir(path.join(dataDir, 'library'));
    expect(libraryEntries).toContain('worlds.json');
    await expect(fsp.access(path.join(dataDir, 'library', 'objects', 'WorldA', 'level.dat'))).rejects.toThrow();

    // 再次扫描是更新而不是重复新增
    const again = await ctx.scanWorlds();
    expect(again.added).toBe(0);
    expect(again.updated).toBe(2);
    expect(again.worlds).toHaveLength(2);
  });

  it('Profile → Profile 复制世界；目标已存在默认拒绝、overwrite 覆盖；同位置拒绝', async () => {
    const scan = await ctx.scanWorlds();
    const world = scan.worlds.find((w) => w.sourceId === 'pa')!;
    const imported = await ctx.importWorldToProfile(world.id, 'pb');
    expect(imported.files).toBe(2);
    expect(imported.bytes).toBeGreaterThan(0);
    const dest = path.join(dataDir, 'instances', 'pb', 'saves', 'WorldA');
    expect(imported.targetPath).toBe(dest);
    expect(await fsp.readFile(path.join(dest, 'level.dat'), 'utf8')).toBe('level:from-alpha');
    expect(await fsp.readFile(path.join(dest, 'region', 'r.0.0.mca'), 'utf8')).toBe('region:from-alpha');
    // 来源世界仍然保留
    expect(await fsp.readFile(path.join(dataDir, 'instances', 'pa', 'saves', 'WorldA', 'level.dat'), 'utf8')).toBe('level:from-alpha');

    await expect(ctx.importWorldToProfile(world.id, 'pb')).rejects.toMatchObject({ code: 'WORLD_TARGET_EXISTS' });
    // 改名导入可避免覆盖
    const renamed = await ctx.importWorldToProfile(world.id, 'pb', { targetName: 'WorldACopy' });
    expect(renamed.targetPath).toBe(path.join(dataDir, 'instances', 'pb', 'saves', 'WorldACopy'));
    // overwrite 覆盖已有目标
    await fsp.writeFile(path.join(dest, 'level.dat'), 'old');
    const overwritten = await ctx.importWorldToProfile(world.id, 'pb', { overwrite: true });
    expect(overwritten.files).toBe(2);
    expect(await fsp.readFile(path.join(dest, 'level.dat'), 'utf8')).toBe('level:from-alpha');

    // 同位置复制被拒绝
    await expect(ctx.importWorldToProfile(world.id, 'pa')).rejects.toMatchObject({ code: 'WORLD_SAME_LOCATION' });
  });

  it('Server ↔ Profile 双向复制：Profile 世界覆盖到服务端主世界；来源不可用时给出可读错误', async () => {
    const scan = await ctx.scanWorlds();
    const profileWorld = scan.worlds.find((w) => w.sourceId === 'pa')!;
    const serverWorld = scan.worlds.find((w) => w.sourceKind === 'server')!;

    // 服务端 → Profile（改名）
    const toClient = await ctx.importWorldToProfile(serverWorld.id, 'pb', { targetName: 'FromServer' });
    expect(await fsp.readFile(path.join(dataDir, 'instances', 'pb', 'saves', 'FromServer', 'level.dat'), 'utf8')).toBe('level:from-server');

    // Profile → 服务端：目标世界目录已存在，默认拒绝
    await expect(ctx.importWorldToServer(profileWorld.id, 'srv1')).rejects.toMatchObject({ code: 'WORLD_TARGET_EXISTS' });
    const toServer = await ctx.importWorldToServer(profileWorld.id, 'srv1', { overwrite: true });
    const targetWorld = path.join(dataDir, 'servers', 'srv1', 'world');
    expect(toServer.targetPath).toBe(targetWorld);
    expect(await fsp.readFile(path.join(targetWorld, 'level.dat'), 'utf8')).toBe('level:from-alpha');
    expect(await fsp.readFile(path.join(targetWorld, 'region', 'r.0.0.mca'), 'utf8')).toBe('region:from-alpha');

    // 移除记录不影响世界文件
    const removed = await ctx.removeWorld(serverWorld.id);
    expect(removed.removed.id).toBe(serverWorld.id);
    expect((await ctx.listWorlds()).some((w) => w.id === serverWorld.id)).toBe(false);
    expect(await fsp.readFile(path.join(dataDir, 'instances', 'pa', 'saves', 'WorldA', 'level.dat'), 'utf8')).toBe('level:from-alpha');

    // 来源被删除后：列表显示不可用，导入给出 WORLD_SOURCE_MISSING
    await fsp.rm(path.join(dataDir, 'instances', 'pa', 'saves', 'WorldA'), { recursive: true, force: true });
    const viewsAfter = await ctx.listWorlds();
    const gone = viewsAfter.find((w) => w.id === profileWorld.id)!;
    expect(gone.available).toBe(false);
    await expect(ctx.importWorldToProfile(profileWorld.id, 'pb')).rejects.toMatchObject({ code: 'WORLD_SOURCE_MISSING' });
    await expect(ctx.importWorldToProfile('nonexistent', 'pb')).rejects.toMatchObject({ code: 'WORLD_NOT_FOUND' });
  });
});
