import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  Downloader,
  EULA_TEMPLATE,
  EULA_URL,
  LauncherError,
  ResourceLibrary,
  SERVER_PROPERTIES_TEMPLATE,
  ServerManager,
  hashBuffer,
  parseEulaState,
  type ServerProviders,
} from '../src/index';

const jarPayload = Buffer.from('PK\u0003\u0004 fake paper server jar '.repeat(50));
const jarMd5 = hashBuffer(jarPayload, ['md5']).md5!;

let httpServer: http.Server;
let baseUrl = '';
let tmpRoot = '';
let serveMode: 'good' | 'corrupt' = 'good';
let requestCount = 0;

beforeAll(async () => {
  httpServer = http.createServer((req, res) => {
    requestCount++;
    if (req.url === '/download/paper.jar') {
      res.writeHead(200);
      res.end(serveMode === 'good' ? jarPayload : Buffer.concat([Buffer.from('X'), jarPayload.subarray(1)]));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const address = httpServer.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

beforeEach(async () => {
  tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-server-test-'));
  serveMode = 'good';
  requestCount = 0;
});

afterEach(async () => {
  await fsp.rm(tmpRoot, { recursive: true, force: true });
});

function makeManager(overrides?: { buildDownload?: Partial<{ url: string; md5: string; sha256: string; size: number }> }): ServerManager {
  const library = new ResourceLibrary(tmpRoot);
  const downloader = new Downloader({ concurrency: 2, retriesPerUrl: 0, retryDelayMs: 5 });
  const fakeProviders = {
    listVersions: async () => ['26.4.1', '1.21.11'],
    listBuilds: async () => [{ build: '133', channel: 'STABLE' }],
    resolveBuild: async () => ({
      build: '133',
      channel: 'STABLE',
      javaMajor: 21,
      download: {
        filename: 'paper-1.21.11-133.jar',
        url: `${baseUrl}/download/paper.jar`,
        md5: jarMd5,
        size: jarPayload.byteLength,
        ...overrides?.buildDownload,
      },
    }),
  } as unknown as ServerProviders;
  return new ServerManager({
    dataDir: tmpRoot,
    library,
    providers: fakeProviders,
    getDownloader: () => downloader,
    resolveUrls: (url) => [url],
    isPortAvailable: async () => true,
  });
}

describe('EULA 解析与模板', () => {
  it('识别 eula=true/false/缺失', () => {
    expect(parseEulaState(null)).toBe('missing');
    expect(parseEulaState('eula=false\n')).toBe('declined');
    expect(parseEulaState('# comment\neula = TRUE\n')).toBe('accepted');
    expect(parseEulaState('eula=true\n')).toBe('accepted');
    expect(parseEulaState('nothing here')).toBe('declined');
  });

  it('默认模板不静默接受 EULA，并包含协议地址', () => {
    expect(EULA_TEMPLATE).toContain(EULA_URL);
    expect(EULA_TEMPLATE).toMatch(/^eula=false$/m);
    expect(parseEulaState(EULA_TEMPLATE)).toBe('declined');
    expect(SERVER_PROPERTIES_TEMPLATE).toContain('server-port=25565');
    expect(SERVER_PROPERTIES_TEMPLATE).toContain('online-mode=true');
  });
});

describe('ServerManager', () => {
  it('创建服务端：校验哈希下载、复制到独立目录、生成模板且不自动同意 EULA', async () => {
    const manager = makeManager();
    const progress: string[] = [];
    const details = await manager.create(
      { name: 'My Paper Server', type: 'paper', minecraft: '1.21.11' },
      { onProgress: (p) => progress.push(String(p.phase)) },
    );

    expect(details.id).toBe('my-paper-server');
    expect(details.dir).toBe(path.join(tmpRoot, 'servers', 'my-paper-server'));
    expect(details.dir.startsWith(path.join(tmpRoot, 'servers'))).toBe(true);
    // 与客户端实例目录严格分离
    await expect(fsp.access(path.join(tmpRoot, 'instances'))).rejects.toThrow();

    expect(await fsp.readFile(details.jarPath!)).toEqual(jarPayload);
    expect(details.jar!.filename).toBe('paper-1.21.11-133.jar');
    expect(details.eulaState).toBe('declined');
    const eulaText = await fsp.readFile(details.eulaPath, 'utf8');
    expect(eulaText).toContain('eula=false');
    const props = await fsp.readFile(details.propertiesPath, 'utf8');
    expect(props).toContain('motd=A Minecraft Server');
    expect(props).toContain('level-type=minecraft\\:normal');
    expect(details.eulaAcceptedAt).toBeNull();
    expect(progress).toContain('server');
    expect(progress).toContain('done');

    // 资源库中登记了服务端对象
    const library = new ResourceLibrary(tmpRoot);
    const index = await library.loadIndex();
    const serverObject = Object.values(index.objects).find((o) => o.kind === 'server');
    expect(serverObject?.hash).toBe(hashBuffer(jarPayload, ['md5']).md5);
    expect(await library.hasObject(serverObject!.hash)).toBe(true);
  });

  it('未显式确认时拒绝写入 eula=true；确认后写入并保留原模板', async () => {
    const manager = makeManager();
    const details = await manager.create({ name: 'Eula Test', type: 'paper', minecraft: '1.21.11' });
    await expect(manager.acceptEula(details.id, { confirmed: false })).rejects.toMatchObject({ code: 'EULA_CONFIRMATION_REQUIRED' });
    await expect(manager.acceptEula(details.id, {} as unknown as { confirmed: boolean })).rejects.toBeInstanceOf(LauncherError);
    expect((await manager.get(details.id)).eulaState).toBe('declined');

    const accepted = await manager.acceptEula(details.id, { confirmed: true });
    expect(accepted.eulaState).toBe('accepted');
    expect(accepted.eulaAcceptedAt).toBeTruthy();
    const text = await fsp.readFile(accepted.eulaPath, 'utf8');
    expect(text).toMatch(/^eula=true$/m);
    expect(text).toContain(EULA_URL);
    // server.properties 不被覆盖
    expect(await fsp.readFile(accepted.propertiesPath, 'utf8')).toContain('server-port=25565');
  });

  it('下载内容哈希不匹配时报错，不生成服务端目录', async () => {
    const manager = makeManager({ buildDownload: { md5: '0'.repeat(32) } });
    await expect(manager.create({ name: 'Bad Hash', type: 'paper', minecraft: '1.21.11' })).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED' });
    await expect(fsp.access(path.join(tmpRoot, 'servers', 'bad-hash'))).rejects.toThrow();
  });

  it('列表与查找', async () => {
    const manager = makeManager();
    await manager.create({ name: 'Server A', type: 'paper', minecraft: '1.21.11' });
    await manager.create({ name: 'Server A', type: 'paper', minecraft: '1.21.11' });
    const list = await manager.list();
    expect(list.map((s) => s.id).sort()).toEqual(['server-a', 'server-a-2']);
    await expect(manager.get('nope')).rejects.toMatchObject({ code: 'SERVER_NOT_FOUND' });
  });

  it('多个服务端实例自动分配空闲端口（25565 起自动避让已有实例）', async () => {
    const manager = makeManager();
    const first = await manager.create({ name: 'Port One', type: 'paper', minecraft: '1.21.11' });
    const second = await manager.create({ name: 'Port Two', type: 'paper', minecraft: '1.21.11' });
    expect(first.port).toBe(25565);
    expect(second.port).toBe(25566);
    expect(await fsp.readFile(first.propertiesPath, 'utf8')).toContain('server-port=25565');
    expect(await fsp.readFile(second.propertiesPath, 'utf8')).toContain('server-port=25566');
    // 手动修改 server.properties 的端口后，新实例会按当前配置避让（25565 仍被占用，25566 已空出）
    const props = await fsp.readFile(second.propertiesPath, 'utf8');
    await fsp.writeFile(second.propertiesPath, props.replace('server-port=25566', 'server-port=25567'), 'utf8');
    const third = await manager.create({ name: 'Port Three', type: 'paper', minecraft: '1.21.11' });
    expect(third.port).toBe(25566);
  });

  it('读取与保存服务器常用配置：server.properties 属性与 server.json 内存配置（-Xms/-Xmx）', async () => {
    const manager = makeManager();
    const created = await manager.create({ name: 'Config Server', type: 'paper', minecraft: '1.21.11' });
    // 默认值来自模板与 javaMajor=21 的默认内存（512–2048 MB）
    expect(created.properties).toMatchObject({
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
    });
    expect(created.java).toEqual({ minMemoryMb: 512, maxMemoryMb: 2048 });
    expect(manager.launchHint(created)).toContain('-Xms512M -Xmx2048M');

    const updated = await manager.updateServerConfig(created.id, {
      properties: {
        port: 25580,
        motd: 'My Modded Server',
        onlineMode: false,
        maxPlayers: 30,
        viewDistance: 12,
        simulationDistance: 8,
        difficulty: 'hard',
        gamemode: 'creative',
        pvp: false,
        whiteList: true,
        enforceWhitelist: true,
        allowFlight: true,
        enableCommandBlock: true,
        spawnProtection: 0,
      },
      java: { minMemoryMb: 1024, maxMemoryMb: 3072 },
    });
    expect(updated.properties).toMatchObject({
      port: 25580,
      motd: 'My Modded Server',
      onlineMode: false,
      maxPlayers: 30,
      viewDistance: 12,
      simulationDistance: 8,
      difficulty: 'hard',
      gamemode: 'creative',
      pvp: false,
      whiteList: true,
      enforceWhitelist: true,
      allowFlight: true,
      enableCommandBlock: true,
      spawnProtection: 0,
    });
    expect(updated.port).toBe(25580);
    expect(updated.java).toEqual({ minMemoryMb: 1024, maxMemoryMb: 3072 });
    expect(manager.launchHint(updated)).toContain('-Xms1024M -Xmx3072M');

    // server.properties 已修改且保留模板中的其它键（如 level-type）；内存写入 server.json
    const propsText = await fsp.readFile(updated.propertiesPath, 'utf8');
    expect(propsText).toContain('server-port=25580');
    expect(propsText).toContain('motd=My Modded Server');
    expect(propsText).toContain('online-mode=false');
    expect(propsText).toContain('max-players=30');
    expect(propsText).toContain('view-distance=12');
    expect(propsText).toContain('simulation-distance=8');
    expect(propsText).toContain('difficulty=hard');
    expect(propsText).toContain('gamemode=creative');
    expect(propsText).toContain('pvp=false');
    expect(propsText).toContain('white-list=true');
    expect(propsText).toContain('enforce-whitelist=true');
    expect(propsText).toContain('allow-flight=true');
    expect(propsText).toContain('enable-command-block=true');
    expect(propsText).toContain('spawn-protection=0');
    expect(propsText).toContain('level-type=minecraft\\:normal');
    const meta = JSON.parse(await fsp.readFile(path.join(updated.dir, 'server.json'), 'utf8'));
    expect(meta.java).toEqual({ minMemoryMb: 1024, maxMemoryMb: 3072 });

    // 重新读取（新的 ServerManager 实例）仍能解析保存的配置
    const reread = await makeManager().list();
    const loaded = await manager.get(created.id);
    expect(loaded.properties.onlineMode).toBe(false);
    expect(loaded.properties.maxPlayers).toBe(30);
    expect(loaded.properties.viewDistance).toBe(12);
    expect(loaded.java).toEqual({ minMemoryMb: 1024, maxMemoryMb: 3072 });
    void reread;

    // 校验失败时不写入任何改动（属性与内存配置保持原样）
    const beforeProps = await fsp.readFile(updated.propertiesPath, 'utf8');
    const beforeJs = await fsp.readFile(path.join(updated.dir, 'server.json'), 'utf8');
    await expect(manager.updateServerConfig(created.id, { properties: { port: 0 } })).rejects.toMatchObject({ code: 'SERVER_CONFIG_INVALID' });
    await expect(manager.updateServerConfig(created.id, { properties: { maxPlayers: 99999 } })).rejects.toMatchObject({ code: 'SERVER_CONFIG_INVALID' });
    await expect(manager.updateServerConfig(created.id, { properties: { viewDistance: 2 } })).rejects.toMatchObject({ code: 'SERVER_CONFIG_INVALID' });
    await expect(manager.updateServerConfig(created.id, { properties: { difficulty: 'nightmare' as never } })).rejects.toMatchObject({ code: 'SERVER_CONFIG_INVALID' });
    await expect(manager.updateServerConfig(created.id, { properties: { motd: 'line1' + String.fromCharCode(10) + 'line2' } })).rejects.toMatchObject({ code: 'SERVER_CONFIG_INVALID' });
    await expect(manager.updateServerConfig(created.id, { java: { minMemoryMb: 4096, maxMemoryMb: 2048 } })).rejects.toMatchObject({ code: 'SERVER_CONFIG_INVALID' });
    await expect(manager.updateServerConfig(created.id, { java: { minMemoryMb: 64 } })).rejects.toMatchObject({ code: 'SERVER_CONFIG_INVALID' });
    // 混合补丁中 Java 非法时，属性也不能被写入
    await expect(
      manager.updateServerConfig(created.id, { properties: { motd: 'Should Not Apply' }, java: { maxMemoryMb: 100 } }),
    ).rejects.toMatchObject({ code: 'SERVER_CONFIG_INVALID' });
    expect(await fsp.readFile(updated.propertiesPath, 'utf8')).toBe(beforeProps);
    expect(await fsp.readFile(path.join(updated.dir, 'server.json'), 'utf8')).toBe(beforeJs);
  });
});
