import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LauncherContext, normalizeManualSeed, normalizeProfile, parseLevelDat, readLevelDatInfo, silentLogger } from '../src/index';

function nbtString(name: string, value: string): Buffer {
  const nameBuf = Buffer.from(name, 'utf8');
  const valueBuf = Buffer.from(value, 'utf8');
  const head = Buffer.alloc(3);
  head.writeUInt8(8, 0);
  head.writeUInt16BE(nameBuf.length, 1);
  const lenBuf = Buffer.alloc(2);
  lenBuf.writeUInt16BE(valueBuf.length, 0);
  return Buffer.concat([head, nameBuf, lenBuf, valueBuf]);
}

function nbtLong(name: string, value: bigint): Buffer {
  const nameBuf = Buffer.from(name, 'utf8');
  const head = Buffer.alloc(3);
  head.writeUInt8(4, 0);
  head.writeUInt16BE(nameBuf.length, 1);
  const valueBuf = Buffer.alloc(8);
  valueBuf.writeBigInt64BE(value, 0);
  return Buffer.concat([head, nameBuf, valueBuf]);
}

function nbtCompound(name: string, payload: Buffer[]): Buffer {
  const nameBuf = Buffer.from(name, 'utf8');
  const head = Buffer.alloc(3);
  head.writeUInt8(10, 0);
  head.writeUInt16BE(nameBuf.length, 1);
  return Buffer.concat([head, nameBuf, ...payload, Buffer.from([0])]);
}

/** 生成最小可用的 level.dat（gzip 压缩的 NBT：Data 复合标签） */
function buildLevelDat(options: { seed?: bigint; worldGenSeed?: bigint; levelName?: string; versionName?: string }): Buffer {
  const dataPayload: Buffer[] = [];
  if (options.seed !== undefined) dataPayload.push(nbtLong('Seed', options.seed));
  if (options.worldGenSeed !== undefined) dataPayload.push(nbtCompound('WorldGenSettings', [nbtLong('seed', options.worldGenSeed)]));
  if (options.levelName) dataPayload.push(nbtString('LevelName', options.levelName));
  if (options.versionName) dataPayload.push(nbtCompound('Version', [nbtString('Name', options.versionName)]));
  const root = Buffer.concat([Buffer.from([10, 0, 0]), nbtCompound('Data', dataPayload), Buffer.from([0])]);
  return zlib.gzipSync(root);
}

async function writeWorld(dir: string, levelDat: Buffer, marker: string): Promise<void> {
  await fsp.mkdir(path.join(dir, 'region'), { recursive: true });
  await fsp.writeFile(path.join(dir, 'level.dat'), levelDat);
  await fsp.writeFile(path.join(dir, 'region', 'r.0.0.mca'), `region:${marker}`);
}

describe('level.dat NBT：读取世界种子（备份/扫描标注）', () => {
  it('解析顶层 Data.Seed（64 位长整型）、LevelName 与 Version.Name', () => {
    const dat = buildLevelDat({ seed: 1234567890123456789n, levelName: 'My World', versionName: '26.4.1' });
    const info = parseLevelDat(dat);
    expect(info.seed).toBe('1234567890123456789');
    expect(info.levelName).toBe('My World');
    expect(info.versionName).toBe('26.4.1');
  });

  it('缺少 Data.Seed 时回退 Data.WorldGenSettings.seed（支持负数）', () => {
    const dat = buildLevelDat({ worldGenSeed: -4172144997902289642n });
    expect(parseLevelDat(dat).seed).toBe('-4172144997902289642');
  });

  it('无效/损坏的 level.dat 不抛错，seed 为 null', () => {
    expect(parseLevelDat(Buffer.from('not a level.dat')).seed).toBeNull();
    expect(parseLevelDat(Buffer.from([10, 0, 0, 0])).seed).toBeNull();
  });

  it('合法 NBT 但 Data 不含 Seed / WorldGenSettings（精简 level.dat）：解析不报错，seed 为 null', () => {
    const dat = buildLevelDat({ levelName: '20261223', versionName: '26.4.1' });
    const info = parseLevelDat(dat);
    expect(info.seed).toBeNull();
    expect(info.levelName).toBe('20261223');
    expect(info.versionName).toBe('26.4.1');
  });

  it('手动种子规范化：接受 64 位整数并规范化，拒绝非整数/越界/空值', () => {
    expect(normalizeManualSeed(' -648181671033107903 ')).toBe('-648181671033107903');
    expect(normalizeManualSeed('+00042')).toBe('42');
    expect(normalizeManualSeed('-9223372036854775808')).toBe('-9223372036854775808');
    expect(normalizeManualSeed('9223372036854775807')).toBe('9223372036854775807');
    expect(() => normalizeManualSeed('')).toThrow(/种子不能为空/);
    expect(() => normalizeManualSeed('hello')).toThrow(/种子格式无效/);
    expect(() => normalizeManualSeed('1.5')).toThrow(/种子格式无效/);
    expect(() => normalizeManualSeed('9223372036854775808')).toThrow(/超出 64 位/);
    expect(() => normalizeManualSeed('-9223372036854775809')).toThrow(/超出 64 位/);
  });

  it('readLevelDatInfo 读取世界目录中的 level.dat；缺失时返回 null', async () => {
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-nbt-'));
    try {
      const dir = path.join(tmp, 'world');
      await writeWorld(dir, buildLevelDat({ seed: 42n }), 'x');
      expect((await readLevelDatInfo(dir)).seed).toBe('42');
      expect((await readLevelDatInfo(path.join(tmp, 'missing'))).seed).toBeNull();
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });
});

describe('世界备份：资源库保存副本，标注种子与体积，运行中需风险确认', () => {
  let dataDir = '';
  let ctx: LauncherContext;
  let profileWorldId = '';
  let serverWorldId = '';
  const profileSeed = 9876543210123456n;
  const serverSeed = -123456789n;

  beforeEach(async () => {
    dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-world-backup-'));
    ctx = await LauncherContext.open({ dataDir, fetchImpl: async () => Promise.reject(new Error('no network')), logger: silentLogger });
    for (const [id, name] of [
      ['pa', 'Alpha'],
      ['pb', 'Beta'],
    ] as const) {
      await ctx.profiles.save(
        normalizeProfile({ id, name, minecraft: '26.4.1', loader: { type: 'fabric', version: '0.20.1' }, mods: [], resourcepacks: [] }, { id }),
      );
    }
    await writeWorld(
      path.join(dataDir, 'instances', 'pa', 'saves', 'AlphaWorld'),
      buildLevelDat({ seed: profileSeed, levelName: 'AlphaWorld', versionName: '26.4.1' }),
      'alpha-v1',
    );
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
    await writeWorld(
      path.join(srvDir, 'world'),
      buildLevelDat({ seed: serverSeed, levelName: 'world' }),
      'server-v1',
    );
    const scan = await ctx.scanWorlds();
    profileWorldId = scan.worlds.find((w) => w.sourceKind === 'profile')!.id;
    serverWorldId = scan.worlds.find((w) => w.sourceKind === 'server')!.id;
  });

  afterEach(async () => {
    await fsp.rm(dataDir, { recursive: true, force: true });
  });

  it('扫描记录种子；备份把世界副本实际保存到资源库并标注种子、体积、文件数与来源', async () => {
    const worlds = await ctx.listWorlds();
    const profileWorld = worlds.find((w) => w.id === profileWorldId)!;
    expect(profileWorld.seed).toBe(profileSeed.toString());
    expect(profileWorld.sourceRunning).toBe(false);

    const backup = await ctx.createWorldBackup(profileWorldId);
    expect(backup.id).toMatch(/^wb_/);
    expect(backup.name).toBe('AlphaWorld');
    expect(backup.seed).toBe(profileSeed.toString());
    expect(backup.files).toBe(2);
    expect(backup.sizeBytes).toBeGreaterThan(0);
    expect(backup.sourceKind).toBe('profile');
    expect(backup.sourceId).toBe('pa');
    expect(backup.forcedWhileRunning).toBeUndefined();
    expect(backup.available).toBe(true);
    expect(backup.backupPath).toBe(path.join(dataDir, 'library', 'world-backups', backup.id, 'world'));
    expect(await fsp.readFile(path.join(backup.backupPath, 'level.dat'))).toEqual(await fsp.readFile(path.join(dataDir, 'instances', 'pa', 'saves', 'AlphaWorld', 'level.dat')));
    expect(await fsp.readFile(path.join(backup.backupPath, 'region', 'r.0.0.mca'), 'utf8')).toBe('region:alpha-v1');
    // 备份索引位于资源库中
    const indexRaw = JSON.parse(await fsp.readFile(path.join(dataDir, 'library', 'world-backups', 'index.json'), 'utf8')) as { backups: { id: string; seed: string; sizeBytes: number }[] };
    expect(indexRaw.backups).toHaveLength(1);
    expect(indexRaw.backups[0]).toMatchObject({ id: backup.id, seed: profileSeed.toString(), sizeBytes: backup.sizeBytes });

    const backups = await ctx.listWorldBackups();
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatchObject({ id: backup.id, seed: profileSeed.toString(), available: true, files: 2 });
    expect(backups[0]!.sizeBytes).toBeGreaterThan(0);
  });

  it('来源正在运行时默认拒绝并提示风险；allowRunning 强制备份会标注 forcedWhileRunning', async () => {
    const originalIsRunning = ctx.gameLauncher.isRunning.bind(ctx.gameLauncher);
    ctx.gameLauncher.isRunning = (id: string) => id === 'pa';
    try {
      const view = (await ctx.listWorlds()).find((w) => w.id === profileWorldId)!;
      expect(view.sourceRunning).toBe(true);
      await expect(ctx.createWorldBackup(profileWorldId)).rejects.toMatchObject({ code: 'WORLD_SOURCE_RUNNING' });
      // 未产生半成品备份
      expect(await ctx.listWorldBackups()).toHaveLength(0);

      const forced = await ctx.createWorldBackup(profileWorldId, { allowRunning: true });
      expect(forced.forcedWhileRunning).toBe(true);
      expect(forced.seed).toBe(profileSeed.toString());
      expect((await ctx.listWorldBackups())[0]!.forcedWhileRunning).toBe(true);
    } finally {
      ctx.gameLauncher.isRunning = originalIsRunning;
    }
    // 服务端：恢复来源运行判断后普通备份不标记 forced
    const backup = await ctx.createWorldBackup(serverWorldId);
    expect(backup.sourceKind).toBe('server');
    expect(backup.seed).toBe(serverSeed.toString());
    expect(backup.forcedWhileRunning).toBeUndefined();
  });

  it('备份可恢复到配置/服务端（覆盖保护与运行中目标拒绝），删除备份不影响原始世界', async () => {
    const backup = await ctx.createWorldBackup(profileWorldId);
    const restored = await ctx.restoreWorldBackupToProfile(backup.id, 'pb', { targetName: 'FromBackup' });
    const dest = path.join(dataDir, 'instances', 'pb', 'saves', 'FromBackup');
    expect(restored.targetPath).toBe(dest);
    expect(restored.files).toBe(2);
    expect(await fsp.readFile(path.join(dest, 'level.dat'))).toEqual(await fsp.readFile(path.join(backup.backupPath, 'level.dat')));
    expect(await fsp.readFile(path.join(dest, 'region', 'r.0.0.mca'), 'utf8')).toBe('region:alpha-v1');
    await expect(ctx.restoreWorldBackupToProfile(backup.id, 'pb', { targetName: 'FromBackup' })).rejects.toMatchObject({ code: 'WORLD_TARGET_EXISTS' });
    // 修改目标后 overwrite 恢复回备份内容
    await fsp.writeFile(path.join(dest, 'region', 'r.0.0.mca'), 'changed');
    await ctx.restoreWorldBackupToProfile(backup.id, 'pb', { targetName: 'FromBackup', overwrite: true });
    expect(await fsp.readFile(path.join(dest, 'region', 'r.0.0.mca'), 'utf8')).toBe('region:alpha-v1');

    // 恢复到服务端：目标世界已存在，默认拒绝；overwrite 覆盖
    await expect(ctx.restoreWorldBackupToServer(backup.id, 'srv1')).rejects.toMatchObject({ code: 'WORLD_TARGET_EXISTS' });
    const restoredServer = await ctx.restoreWorldBackupToServer(backup.id, 'srv1', { overwrite: true });
    expect(restoredServer.targetPath).toBe(path.join(dataDir, 'servers', 'srv1', 'world'));
    expect(await fsp.readFile(path.join(dataDir, 'servers', 'srv1', 'world', 'region', 'r.0.0.mca'), 'utf8')).toBe('region:alpha-v1');

    // 目标服务端运行中拒绝恢复
    const originalServerRunning = ctx.serverRunner.isRunning.bind(ctx.serverRunner);
    ctx.serverRunner.isRunning = (id: string) => id === 'srv1';
    try {
      await expect(ctx.restoreWorldBackupToServer(backup.id, 'srv1', { overwrite: true })).rejects.toMatchObject({ code: 'SERVER_RUNNING' });
    } finally {
      ctx.serverRunner.isRunning = originalServerRunning;
    }

    // 删除备份：只删资源库中的副本，原世界保留
    const removed = await ctx.deleteWorldBackup(backup.id);
    expect(removed.removed.id).toBe(backup.id);
    expect(await ctx.listWorldBackups()).toHaveLength(0);
    await expect(fsp.access(backup.backupPath)).rejects.toThrow();
    expect(await fsp.readFile(path.join(dataDir, 'instances', 'pa', 'saves', 'AlphaWorld', 'region', 'r.0.0.mca'), 'utf8')).toBe('region:alpha-v1');
    await expect(ctx.restoreWorldBackupToProfile(backup.id, 'pb')).rejects.toMatchObject({ code: 'WORLD_BACKUP_NOT_FOUND' });
  });

  it('level.dat 不含种子时：可手动输入种子（保存到世界记录、扫描保留、备份标注手动种子）并可清除', async () => {
    // 模拟用户的精简 level.dat：合法 NBT 但无 Seed / WorldGenSettings
    await writeWorld(path.join(dataDir, 'instances', 'pa', 'saves', 'NoSeedWorld'), buildLevelDat({ levelName: 'NoSeedWorld', versionName: '26.4.1' }), 'noseed');
    const scan = await ctx.scanWorlds();
    const noSeed = scan.worlds.find((w) => w.name === 'NoSeedWorld')!;
    expect(noSeed.seed).toBeNull();
    expect(noSeed.manualSeed).toBeUndefined();

    // 未手动输入时备份：种子为未知（null），不错误地写入任何种子
    const backupNoSeed = await ctx.createWorldBackup(noSeed.id);
    expect(backupNoSeed.seed).toBeNull();
    expect(backupNoSeed.seedManual).toBeUndefined();

    // 手动设置种子（用户报告的世界种子）
    const updated = await ctx.setWorldManualSeed(noSeed.id, '-648181671033107903');
    expect(updated.manualSeed).toBe('-648181671033107903');
    expect(updated.seed).toBe('-648181671033107903');
    // 重新扫描不应清除手动种子
    const rescan = await ctx.scanWorlds();
    const afterRescan = rescan.worlds.find((w) => w.id === noSeed.id)!;
    expect(afterRescan.manualSeed).toBe('-648181671033107903');
    expect(afterRescan.seed).toBe('-648181671033107903');

    // 带手动种子的备份：记录种子与 seedManual 标记
    const backupManual = await ctx.createWorldBackup(noSeed.id);
    expect(backupManual.seed).toBe('-648181671033107903');
    expect(backupManual.seedManual).toBe(true);
    expect((await ctx.listWorldBackups()).find((b) => b.id === backupManual.id)?.seedManual).toBe(true);

    // 备份时直接传入 manualSeed（可覆盖/首次设置），并校验非法种子
    await expect(ctx.createWorldBackup(noSeed.id, { manualSeed: 'not-a-seed' })).rejects.toMatchObject({ code: 'WORLD_SEED_INVALID' });
    const backupWithSeedOption = await ctx.createWorldBackup(noSeed.id, { manualSeed: '123456789' });
    expect(backupWithSeedOption.seed).toBe('123456789');
    expect(backupWithSeedOption.seedManual).toBe(true);
    expect((await ctx.listWorlds()).find((w) => w.id === noSeed.id)?.manualSeed).toBe('123456789');

    // 清除手动种子后恢复自动读取（level.dat 仍无种子 → 未知）
    const cleared = await ctx.setWorldManualSeed(noSeed.id, null);
    expect(cleared.manualSeed).toBeUndefined();
    expect(cleared.seed).toBeNull();
    await expect(ctx.setWorldManualSeed(noSeed.id, '1.2')).rejects.toMatchObject({ code: 'WORLD_SEED_INVALID' });
  });
});
