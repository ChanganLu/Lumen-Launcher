import { EventEmitter } from 'node:events';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  LauncherContext,
  ServerRunner,
  allocateServerPort,
  detectPlatform,
  normalizeProfile,
  parseServerPort,
  parseServerProperty,
  setServerPort,
  silentLogger,
  type JavaService,
  type Requirement,
  type ServerDetails,
  type ServerManager,
  type ServerProcessInfo,
} from '../src/index';

class FakeChild extends EventEmitter {
  pid = 4242;
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  stdinData: string[] = [];

  constructor() {
    super();
    this.stdin.on('data', (chunk: Buffer) => this.stdinData.push(chunk.toString()));
  }

  kill(): boolean {
    this.killed = true;
    this.emit('exit', null, 'SIGTERM');
    return true;
  }
}

describe('服务端端口解析与自动分配', () => {
  it('解析 server-port 与 level-name；缺失时回退默认值', () => {
    expect(parseServerPort('server-port=25566\nmotd=x\n')).toBe(25566);
    expect(parseServerPort('# server-port=123\nserver-port = 25570 ')).toBe(25570);
    expect(parseServerPort('motd=x\n')).toBe(25565);
    expect(parseServerPort('server-port=99999\n')).toBe(25565);
    expect(parseServerProperty('level-name=MyWorld\nserver-port=25565\n', 'level-name', 'world')).toBe('MyWorld');
    expect(parseServerProperty(null, 'level-name', 'world')).toBe('world');
  });

  it('setServerPort 只替换/追加 server-port，不破坏其它配置', () => {
    const updated = setServerPort('motd=Hello\nserver-port=25565\nonline-mode=true\n', 25567);
    expect(updated).toContain('server-port=25567');
    expect(updated).toContain('motd=Hello');
    expect(updated).not.toContain('server-port=25565');
    const appended = setServerPort('motd=Hello\n', 25568);
    expect(appended).toContain('server-port=25568');
    expect(appended).toContain('motd=Hello');
  });

  it('allocateServerPort 从 25565 起跳过已占用与不可用端口', async () => {
    const port = await allocateServerPort(new Set([25565, 25567]), async (p) => p !== 25566);
    expect(port).toBe(25568);
    expect(await allocateServerPort(new Set(), async () => true)).toBe(25565);
  });
});

describe('ServerRunner：启动/就绪/停止与错误检查', () => {
  let tmpRoot = '';
  let details: ServerDetails;
  let fake: FakeChild;
  let capturedArgs: string[] = [];
  let capturedCwd = '';

  beforeEach(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-server-runner-'));
    const dir = path.join(tmpRoot, 'servers', 'srv1');
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, 'fabric-server-launch.jar'), 'fake');
    await fsp.writeFile(path.join(dir, 'server.properties'), 'server-port=25565\nlevel-name=world\n');
    await fsp.writeFile(path.join(dir, 'eula.txt'), 'eula=true\n');
    details = {
      formatVersion: 2,
      id: 'srv1',
      name: 'Test Server',
      type: 'fabric',
      minecraft: '1.21.11',
      build: '0.18.1',
      loaderVersion: '0.18.1',
      javaMajor: 21,
      launch: { kind: 'jar', jarFile: 'fabric-server-launch.jar' },
      mods: [],
      lockedMods: [],
      eulaAcceptedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      dir,
      propertiesPath: path.join(dir, 'server.properties'),
      eulaPath: path.join(dir, 'eula.txt'),
      modsDir: path.join(dir, 'mods'),
      eulaState: 'accepted',
      port: 25565,
      levelName: 'world',
      properties: {
        port: 25565,
        motd: 'A Minecraft Server',
        onlineMode: true,
        maxPlayers: 20,
        viewDistance: 10,
        simulationDistance: 10,
        difficulty: 'easy',
        gamemode: 'survival',
        pvp: true,
        whiteList: false,
        enforceWhitelist: false,
        allowFlight: false,
        enableCommandBlock: false,
        spawnProtection: 16,
        levelName: 'world',
      },
      java: { minMemoryMb: 512, maxMemoryMb: 2048 },
    } as ServerDetails;
    fake = new FakeChild();
    capturedArgs = [];
    capturedCwd = '';
  });

  afterEach(async () => {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  });

  function makeRunner(overrides?: { portAvailable?: boolean; getServer?: () => Promise<ServerDetails> }) {
    return new ServerRunner({
      servers: { get: overrides?.getServer ?? (async () => details) } as unknown as Pick<ServerManager, 'get'>,
      javaService: () => ({ ensureJava: async () => ({ java: { path: 'java', version: '21.0.1', major: 21 } }) }) as unknown as JavaService,
      platform: detectPlatform(),
      isPortAvailable: async () => overrides?.portAvailable ?? true,
      spawnProcess: (command, args, opts) => {
        capturedArgs = [command, ...args];
        capturedCwd = opts.cwd;
        return fake as unknown as ChildProcess;
      },
      logger: silentLogger,
    });
  }

  it('未同意 EULA 时拒绝启动；端口被占用时给出可读错误', async () => {
    const runner = makeRunner();
    const declinedRunner = makeRunner({ getServer: async () => ({ ...details, eulaState: 'declined' }) });
    await expect(declinedRunner.start('srv1')).rejects.toMatchObject({ code: 'EULA_CONFIRMATION_REQUIRED' });
    const busyRunner = makeRunner({ portAvailable: false });
    await expect(busyRunner.start('srv1')).rejects.toMatchObject({ code: 'SERVER_PORT_IN_USE' });
    expect(runner.status('srv1').state).toBe('stopped');
  });

  it('启动后台进程、识别 Done 为运行中、收集日志，并通过 stop 优雅停止', async () => {
    const runner = makeRunner();
    const states: string[] = [];
    const logs: string[] = [];
    const info = await runner.start('srv1', {
      memoryMb: 1024,
      onState: (s) => states.push(s.state),
      onLog: (line) => logs.push(line),
    });
    expect(info.state).toBe('starting');
    expect(info.pid).toBe(4242);
    expect(info.port).toBe(25565);
    expect(capturedArgs[0]).toBe('java');
    expect(capturedArgs).toContain('-Xmx1024M');
    expect(capturedArgs).toEqual(expect.arrayContaining(['-jar', 'fabric-server-launch.jar', 'nogui']));
    expect(capturedCwd).toBe(details.dir);

    fake.stdout.write('[12:00:00] [Server thread/INFO]: Starting minecraft server version 1.21.11\n');
    fake.stdout.write('[12:00:01] [Server thread/INFO]: Done (1.234s)! For help, type "help"\n');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(runner.status('srv1').state).toBe('running');
    expect(states).toContain('starting');
    expect(states).toContain('running');
    expect(logs.join('\n')).toContain('Done (1.234s)!');
    expect(runner.isRunning('srv1')).toBe(true);
    const logFile = info.logFile!;
    expect(await fsp.readFile(logFile, 'utf8')).toContain('Starting minecraft server');

    // 重复启动给出可读错误
    await expect(runner.start('srv1')).rejects.toMatchObject({ code: 'SERVER_ALREADY_RUNNING' });

    const stopPromise = runner.stop('srv1', { timeoutMs: 3000 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.stdinData.join('')).toContain('stop\n');
    expect(runner.status('srv1').state).toBe('stopping');
    fake.stdout.write('[12:00:05] [Server thread/INFO]: Stopping the server\n');
    fake.emit('exit', 0, null);
    const stopped = await stopPromise;
    expect(stopped.state).toBe('stopped');
    expect(stopped.exitCode).toBe(0);
    expect(runner.isRunning('srv1')).toBe(false);
    expect((await runner.waitForExit('srv1')).state).toBe('stopped');
  });

  it('未传 memoryMb 时使用服务端保存的内存配置（-Xms/-Xmx）；--memory 覆盖最大内存', async () => {
    const configured = makeRunner({ getServer: async () => ({ ...details, java: { minMemoryMb: 768, maxMemoryMb: 2560 } }) });
    await configured.start('srv1');
    expect(capturedArgs).toEqual(expect.arrayContaining(['-Xms768M', '-Xmx2560M']));
    fake.emit('exit', 0, null);
    await configured.waitForExit('srv1');

    // 使用新的假子进程测试显式 memoryMb 覆盖最大内存
    fake = new FakeChild();
    capturedArgs = [];
    const overridden = makeRunner({ getServer: async () => ({ ...details, java: { minMemoryMb: 768, maxMemoryMb: 2560 } }) });
    await overridden.start('srv1', { memoryMb: 6144 });
    expect(capturedArgs).toEqual(expect.arrayContaining(['-Xms768M', '-Xmx6144M']));
    await overridden.stop('srv1', { force: true });
  });

  it('就绪前异常退出记录为启动失败并保留错误信息', async () => {
    const runner = makeRunner();
    await runner.start('srv1');
    fake.stderr.write('Error: something went wrong\n');
    fake.emit('exit', 1, null);
    const finalInfo = await runner.waitForExit('srv1');
    expect(finalInfo.state).toBe('failed');
    expect(finalInfo.exitCode).toBe(1);
    expect(finalInfo.error).toContain('退出码 1');
    expect(finalInfo.recentLogs.join('\n')).toContain('something went wrong');
  });
});

describe('从游戏配置导入服务端（过滤客户端模组/资源包，可强制保留）', () => {
  let tmp = '';
  afterEach(async () => {
    await fsp.rm(tmp, { recursive: true, force: true });
  });

  function localReq(modId: string, title: string, side: 'client' | 'server' | 'both' | 'unknown'): Requirement {
    return {
      source: 'local',
      project: `local:${modId}`,
      title,
      mode: 'pinned',
      pinnedVersionId: 'a'.repeat(40),
      pinnedVersionNumber: '1.0.0',
      local: {
        filename: `${modId}.jar`,
        sha1: 'a'.repeat(40),
        size: 100,
        format: 'fabric',
        modId,
        version: '1.0.0',
        side,
      },
    };
  }

  it('保留版本与加载器；默认过滤仅客户端模组与资源包；forceKeep 强制保留并标记', async () => {
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-import-profile-'));
    const ctx = await LauncherContext.open({ dataDir: tmp, fetchImpl: async () => Promise.reject(new Error('no network')), logger: silentLogger });
    const profile = normalizeProfile(
      {
        id: 'imp',
        name: 'Client Pack',
        minecraft: '26.4.1',
        loader: { type: 'fabric', version: '0.20.1' },
        mods: [
          localReq('mod_client', 'Client Mod', 'client'),
          localReq('mod_server', 'Server Mod', 'server'),
          localReq('mod_both', 'Both Mod', 'both'),
          localReq('mod_unknown', 'Unknown Mod', 'unknown'),
        ],
        resourcepacks: [
          {
            source: 'local',
            project: 'local:MyPack',
            title: 'My Pack',
            mode: 'pinned',
            pinnedVersionId: 'b'.repeat(40),
            local: { filename: 'pack.zip', sha1: 'b'.repeat(40), size: 50, format: 'resourcepack' },
          },
        ],
      },
      { id: 'imp' },
    );
    await ctx.profiles.save(profile);

    let createdInput: { name: string; type: string; minecraft: string; build?: string } | undefined;
    const added: Partial<Requirement>[] = [];
    const fakeServer = { id: 'imported-srv', name: 'Imported', mods: [], lockedMods: [] } as unknown as ServerDetails;
    (ctx as unknown as { createServer: (input: { name: string; type: string; minecraft: string; build?: string }) => Promise<ServerDetails> }).createServer = async (input) => {
      createdInput = input;
      return fakeServer;
    };
    (ctx as unknown as { addServerMod: (id: string, req: Partial<Requirement>) => Promise<ServerDetails> }).addServerMod = async (_id, req) => {
      added.push(req);
      return fakeServer;
    };
    (ctx as unknown as { getServer: (id: string) => Promise<ServerDetails> }).getServer = async () => fakeServer;

    const result = await ctx.importProfileToServer({ profileId: 'imp', name: 'Imported Server', forceKeep: ['Client Mod'] });
    expect(createdInput).toMatchObject({ name: 'Imported Server', type: 'fabric', minecraft: '26.4.1', build: '0.20.1' });
    expect(result.importedMods).toEqual(['Client Mod', 'Server Mod', 'Both Mod', 'Unknown Mod']);
    expect(result.forcedKeptMods).toEqual(['Client Mod']);
    expect(result.skippedClientMods).toEqual([]);
    expect(result.skippedResourcepacks).toBe(1);
    expect(result.failedMods).toEqual([]);
    expect(added.map((r) => r.title)).toEqual(['Client Mod', 'Server Mod', 'Both Mod', 'Unknown Mod']);
    const forcedReq = added.find((r) => r.title === 'Client Mod')!;
    expect(forcedReq.local?.allowIncompatible).toBe(true);
    expect((forcedReq.local?.reasons ?? []).join('；')).toContain('强制保留');

    // 不强制保留时：仅客户端模组被过滤
    added.length = 0;
    const filtered = await ctx.importProfileToServer({ profileId: 'imp' });
    expect(filtered.importedMods).toEqual(['Server Mod', 'Both Mod', 'Unknown Mod']);
    expect(filtered.skippedClientMods.map((m) => m.title)).toEqual(['Client Mod']);
    expect(filtered.forcedKeptMods).toEqual([]);
    expect(filtered.server.name).toBe('Imported');
  });
});

// 防止 TS 未使用类型告警（仅类型引用）
export type _ProcessInfo = ServerProcessInfo;
