import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  LauncherContext,
  LauncherError,
  detectPlatform,
  hashBuffer,
  type FetchLike,
} from '../src/index';

const text = (s: string) => Buffer.from(s, 'utf8');
const sha1 = (buf: Buffer) => hashBuffer(buf, ['sha1']).sha1!;

// ---------- 构造一套完全本地化的“迷你 Minecraft 生态” ----------
const clientJar = text('fake minecraft client jar bytes');
const clientSha1 = sha1(clientJar);
const logConfig = text('<Configuration status="WARN"><Appenders/></Configuration>');
const logSha1 = sha1(logConfig);
const plainLib = text('plain library jar bytes');
const plainSha1 = sha1(plainLib);
const nativeWinLib = text('native classifier windows jar bytes');
const nativeWinSha1 = sha1(nativeWinLib);
const nativeMacLib = text('native classifier macos jar bytes');
const nativeMacSha1 = sha1(nativeMacLib);
const legacyArtifact = text('legacy natives artifact jar');
const legacyArtifactSha1 = sha1(legacyArtifact);
const legacyNativeZip = Buffer.from(
  zipSync({
    'lwjgl64.dll': strToU8('mock dll'),
    'META-INF/MANIFEST.MF': strToU8('Manifest-Version: 1.0'),
    'lwjgl64.dll.sha1': strToU8('ignored'),
  }),
);
const legacyNativeSha1 = sha1(legacyNativeZip);
const fabricLoaderJar = text('fabric loader jar bytes');
const fabricLoaderSha1 = sha1(fabricLoaderJar);
const asset1 = text('asset one: some sound file');
const asset1Sha1 = sha1(asset1);
const asset2 = text('asset two: some lang file');
const asset2Sha1 = sha1(asset2);
const sodiumReleaseJar = text('sodium release jar bytes');
const sodiumReleaseSha1 = sha1(sodiumReleaseJar);
const sodiumBetaJar = text('sodium beta jar bytes');
const sodiumBetaSha1 = sha1(sodiumBetaJar);
const fabricApiJar = text('fabric api jar bytes');
const fabricApiSha1 = sha1(fabricApiJar);
const betaOnlyJar = text('beta only mod jar bytes');
const betaOnlySha1 = sha1(betaOnlyJar);
const resourcePackZip = text('resource pack zip bytes');
const resourcePackSha1 = sha1(resourcePackZip);

const assetIndexBytes = text(
  JSON.stringify({
    objects: {
      'minecraft/sounds/a.ogg': { hash: asset1Sha1, size: asset1.length },
      'minecraft/lang/en.json': { hash: asset2Sha1, size: asset2.length },
    },
  }),
);
const assetIndexSha1 = sha1(assetIndexBytes);

const versionJsonObject = {
  id: '1.0-test',
  type: 'release',
  mainClass: 'net.minecraft.client.main.Main',
  arguments: {
    jvm: [
      '-Djava.library.path=${natives_directory}/java',
      '-Dorg.lwjgl.system.SharedLibraryExtractPath=${natives_directory}/lwjgl',
      '-Dminecraft.launcher.brand=${launcher_name}',
      '-cp',
      '${classpath}',
    ],
    game: [
      '--username',
      '${auth_player_name}',
      '--version',
      '${version_name}',
      '--gameDir',
      '${game_directory}',
      '--assetsDir',
      '${assets_root}',
      '--assetIndex',
      '${assets_index_name}',
      '--uuid',
      '${auth_uuid}',
      '--accessToken',
      '${auth_access_token}',
      '--versionType',
      '${version_type}',
      { rules: [{ action: 'allow', features: { has_custom_resolution: true } }], value: ['--width', '${resolution_width}', '--height', '${resolution_height}'] },
    ],
  },
  libraries: [
    {
      name: 'com.example:plain:1.0',
      downloads: {
        artifact: {
          path: 'com/example/plain/1.0/plain-1.0.jar',
          sha1: plainSha1,
          size: plainLib.length,
          url: 'https://libraries.minecraft.net/com/example/plain/1.0/plain-1.0.jar',
        },
      },
    },
    {
      name: 'com.example:nat:1.0:natives-windows',
      downloads: {
        artifact: {
          path: 'com/example/nat/1.0/nat-1.0-natives-windows.jar',
          sha1: nativeWinSha1,
          size: nativeWinLib.length,
          url: 'https://libraries.minecraft.net/com/example/nat/1.0/nat-1.0-natives-windows.jar',
        },
      },
      rules: [{ action: 'allow', os: { name: 'windows' } }],
    },
    {
      name: 'com.example:nat:1.0:natives-macos',
      downloads: {
        artifact: {
          path: 'com/example/nat/1.0/nat-1.0-natives-macos.jar',
          sha1: nativeMacSha1,
          size: nativeMacLib.length,
          url: 'https://libraries.minecraft.net/com/example/nat/1.0/nat-1.0-natives-macos.jar',
        },
      },
      rules: [{ action: 'allow', os: { name: 'osx' } }],
    },
    {
      name: 'legacy:nat:2.0',
      downloads: {
        artifact: {
          path: 'legacy/nat/2.0/nat-2.0.jar',
          sha1: legacyArtifactSha1,
          size: legacyArtifact.length,
          url: 'https://libraries.minecraft.net/legacy/nat/2.0/nat-2.0.jar',
        },
        classifiers: {
          'natives-windows-64': {
            path: 'legacy/nat/2.0/nat-2.0-natives-windows-64.jar',
            sha1: legacyNativeSha1,
            size: legacyNativeZip.length,
            url: 'https://libraries.minecraft.net/legacy/nat/2.0/nat-2.0-natives-windows-64.jar',
          },
        },
      },
      natives: { windows: 'natives-windows-${arch}' },
      extract: { exclude: ['META-INF/'] },
    },
  ],
  downloads: {
    client: {
      url: `https://piston-data.mojang.com/v1/objects/${clientSha1}/client.jar`,
      sha1: clientSha1,
      size: clientJar.length,
    },
  },
  assetIndex: {
    id: 'test-assets',
    sha1: assetIndexSha1,
    size: assetIndexBytes.length,
    totalSize: asset1.length + asset2.length,
    url: `https://piston-meta.mojang.com/v1/packages/${assetIndexSha1}/test-assets.json`,
  },
  javaVersion: { component: 'java-runtime-epsilon', majorVersion: 25 },
  logging: {
    client: {
      argument: '-Dlog4j.configurationFile=${path}',
      file: {
        id: 'client-1.21.2.xml',
        sha1: logSha1,
        size: logConfig.length,
        url: `https://piston-data.mojang.com/v1/objects/${logSha1}/client-1.21.2.xml`,
      },
      type: 'log4j2-xml',
    },
  },
};
const versionJsonBytes = text(JSON.stringify(versionJsonObject));
const versionJsonSha1 = sha1(versionJsonBytes);

const manifestObject = {
  latest: { release: '1.0-test', snapshot: '1.0-test' },
  versions: [
    {
      id: '1.0-test',
      type: 'release',
      url: `https://piston-meta.mojang.com/v1/packages/${versionJsonSha1}/1.0-test.json`,
      time: '2026-01-01T00:00:00+00:00',
      releaseTime: '2026-01-01T00:00:00+00:00',
      sha1: versionJsonSha1,
      complianceLevel: 1,
    },
  ],
};

const fabricProfileObject = {
  id: 'fabric-loader-0.1.0-1.0-test',
  inheritsFrom: '1.0-test',
  mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient',
  arguments: { jvm: ['-DFabricMcEmu= net.minecraft.client.main.Main '], game: [] },
  libraries: [
    {
      name: 'net.fabricmc:fabric-loader:0.1.0',
      url: 'https://maven.fabricmc.net/',
      sha1: fabricLoaderSha1,
      size: fabricLoaderJar.length,
    },
  ],
};

const sodiumRelease = {
  id: 'sodrel1',
  project_id: 'AANobbMI',
  name: 'Sodium 1.0.0',
  version_number: 'mc1.0-test-1.0.0',
  version_type: 'release',
  game_versions: ['1.0-test'],
  loaders: ['fabric'],
  date_published: '2026-06-01T00:00:00Z',
  files: [
    {
      url: 'https://cdn.modrinth.com/data/AANobbMI/sodium-1.0.0.jar',
      filename: 'sodium-1.0.0.jar',
      primary: true,
      size: sodiumReleaseJar.length,
      hashes: { sha1: sodiumReleaseSha1 },
    },
  ],
  dependencies: [{ version_id: null, project_id: 'P7dR8mSH', dependency_type: 'required' }],
};
const sodiumBeta = {
  id: 'sodbeta1',
  project_id: 'AANobbMI',
  name: 'Sodium 1.1.0-beta',
  version_number: 'mc1.0-test-1.1.0-beta',
  version_type: 'beta',
  game_versions: ['1.0-test'],
  loaders: ['fabric'],
  date_published: '2026-12-01T00:00:00Z',
  files: [
    {
      url: 'https://cdn.modrinth.com/data/AANobbMI/sodium-1.1.0-beta.jar',
      filename: 'sodium-1.1.0-beta.jar',
      primary: true,
      size: sodiumBetaJar.length,
      hashes: { sha1: sodiumBetaSha1 },
    },
  ],
  dependencies: [],
};
const sodiumOldMc = {
  id: 'sodold1',
  project_id: 'AANobbMI',
  name: 'Sodium 0.9 for old MC',
  version_number: 'mc0.9-0.9.0',
  version_type: 'release',
  game_versions: ['0.9'],
  loaders: ['fabric'],
  date_published: '2025-01-01T00:00:00Z',
  files: [{ url: 'https://cdn.modrinth.com/data/AANobbMI/sodium-old.jar', filename: 'sodium-old.jar', primary: true, hashes: { sha1: 'f'.repeat(40) } }],
  dependencies: [],
};
const fabricApiVersion = {
  id: 'fapi1',
  project_id: 'P7dR8mSH',
  name: 'Fabric API 0.1.0',
  version_number: '0.1.0+1.0-test',
  version_type: 'release',
  game_versions: ['1.0-test'],
  loaders: ['fabric'],
  date_published: '2026-05-01T00:00:00Z',
  files: [
    {
      url: 'https://cdn.modrinth.com/data/P7dR8mSH/fabric-api-0.1.0.jar',
      filename: 'fabric-api-0.1.0.jar',
      primary: true,
      size: fabricApiJar.length,
      hashes: { sha1: fabricApiSha1 },
    },
  ],
  dependencies: [],
};
const betaOnlyVersion = {
  id: 'betaonly-v1',
  project_id: 'BETAONLY',
  name: 'Beta Only 1.0-beta',
  version_number: '1.0-beta',
  version_type: 'beta',
  game_versions: ['1.0-test'],
  loaders: ['fabric'],
  date_published: '2026-11-01T00:00:00Z',
  files: [
    {
      url: 'https://cdn.modrinth.com/data/BETAONLY/betaonly-1.0.jar',
      filename: 'betaonly-1.0.jar',
      primary: true,
      size: betaOnlyJar.length,
      hashes: { sha1: betaOnlySha1 },
    },
  ],
  dependencies: [],
};
const majorOnlyVersion = {
  id: 'majoronly-v1',
  project_id: 'MAJORONLY',
  name: 'Major Only 1.0',
  version_number: '1.0-major',
  version_type: 'release',
  game_versions: ['1.0'],
  loaders: ['fabric'],
  date_published: '2026-06-01T00:00:00Z',
  files: [{ url: 'https://cdn.modrinth.com/data/MAJORONLY/majoronly-1.0.jar', filename: 'majoronly-1.0.jar', primary: true, size: 10, hashes: { sha1: '6'.repeat(40) } }],
  dependencies: [],
};
const majorOnlyOldVersion = {
  id: 'majoronly-old',
  project_id: 'MAJORONLY',
  name: 'Major Only old for Forge 0.8',
  version_number: '0.1-old',
  version_type: 'beta',
  game_versions: ['0.8'],
  loaders: ['forge'],
  date_published: '2025-01-01T00:00:00Z',
  files: [{ url: 'https://cdn.modrinth.com/data/MAJORONLY/majoronly-old.jar', filename: 'majoronly-old.jar', primary: true, size: 10, hashes: { sha1: '7'.repeat(40) } }],
  dependencies: [],
};
const resourcePackOldVersion = {
  id: 'rpold1',
  project_id: 'NICERP',
  name: 'Nice RP old 0.9',
  version_number: '0.9',
  version_type: 'release',
  game_versions: ['0.9'],
  loaders: ['minecraft'],
  date_published: '2025-01-01T00:00:00Z',
  files: [{ url: 'https://cdn.modrinth.com/data/NICERP/nicerp-old.zip', filename: 'nicerp-old.zip', primary: true, size: 10, hashes: { sha1: '8'.repeat(40) } }],
  dependencies: [],
};
const resourcePackVersion = {
  id: 'rp1',
  project_id: 'NICERP',
  name: 'Nice RP 1.0',
  version_number: '1.0',
  version_type: 'release',
  game_versions: ['1.0-test'],
  loaders: ['minecraft'],
  date_published: '2026-07-01T00:00:00Z',
  files: [
    {
      url: 'https://cdn.modrinth.com/data/NICERP/nicerp.zip',
      filename: 'nicerp.zip',
      primary: true,
      size: resourcePackZip.length,
      hashes: { sha1: resourcePackSha1 },
    },
  ],
  dependencies: [],
};

// ---------- 本地 HTTP 服务 ----------
type Route = { status?: number; body: Buffer | string; contentType?: string };
const routes = new Map<string, Route>();
function route(pathname: string, body: Buffer | string | object, contentType = 'application/octet-stream'): void {
  const payload = typeof body === 'string' ? body : Buffer.isBuffer(body) ? body : JSON.stringify(body);
  routes.set(pathname, { body: payload, contentType });
}

// 注册所有路由
route('/mc/game/version_manifest_v2.json', manifestObject, 'application/json');
route(`/v1/packages/${versionJsonSha1}/1.0-test.json`, versionJsonBytes, 'application/json');
route(`/v1/packages/${assetIndexSha1}/test-assets.json`, assetIndexBytes, 'application/json');
route(`/v1/objects/${clientSha1}/client.jar`, clientJar);
route(`/v1/objects/${logSha1}/client-1.21.2.xml`, logConfig);
route('/com/example/plain/1.0/plain-1.0.jar', plainLib);
route('/com/example/nat/1.0/nat-1.0-natives-windows.jar', nativeWinLib);
route('/com/example/nat/1.0/nat-1.0-natives-macos.jar', nativeMacLib);
route('/legacy/nat/2.0/nat-2.0.jar', legacyArtifact);
route('/legacy/nat/2.0/nat-2.0-natives-windows-64.jar', legacyNativeZip);
route('/net/fabricmc/fabric-loader/0.1.0/fabric-loader-0.1.0.jar', fabricLoaderJar);
route(`/${asset1Sha1.slice(0, 2)}/${asset1Sha1}`, asset1);
route(`/${asset2Sha1.slice(0, 2)}/${asset2Sha1}`, asset2);
route('/v2/versions/loader/1.0-test', [{ loader: { version: '0.1.0', stable: true } }], 'application/json');
route('/v2/versions/loader/1.0-test/0.1.0/profile/json', fabricProfileObject, 'application/json');
route('/v2/project/sodium', { id: 'AANobbMI', slug: 'sodium', title: 'Sodium', description: 'Rendering engine', project_type: 'mod' }, 'application/json');
route('/v2/project/AANobbMI/version', [sodiumRelease, sodiumBeta, sodiumOldMc], 'application/json');
route('/v2/version/sodbeta1', sodiumBeta, 'application/json');
route('/v2/project/fabric-api', { id: 'P7dR8mSH', slug: 'fabric-api', title: 'Fabric API', description: 'Core API', project_type: 'mod' }, 'application/json');
route('/v2/project/P7dR8mSH', { id: 'P7dR8mSH', slug: 'fabric-api', title: 'Fabric API', description: 'Core API', project_type: 'mod' }, 'application/json');
route('/v2/project/P7dR8mSH/version', [fabricApiVersion], 'application/json');
route('/v2/project/betaonly', { id: 'BETAONLY', slug: 'betaonly', title: 'Beta Only', description: 'Only beta', project_type: 'mod' }, 'application/json');
route('/v2/project/BETAONLY', { id: 'BETAONLY', slug: 'betaonly', title: 'Beta Only', description: 'Only beta', project_type: 'mod' }, 'application/json');
route('/v2/project/BETAONLY/version', [betaOnlyVersion], 'application/json');
route('/v2/version/betaonly-v1', betaOnlyVersion, 'application/json');
route('/v2/project/nicerp', { id: 'NICERP', slug: 'nicerp', title: 'Nice RP', description: 'A pack', project_type: 'resourcepack' }, 'application/json');
route('/v2/project/NICERP', { id: 'NICERP', slug: 'nicerp', title: 'Nice RP', description: 'A pack', project_type: 'resourcepack' }, 'application/json');
route('/v2/project/NICERP/version', [resourcePackVersion, resourcePackOldVersion], 'application/json');
route('/v2/version/rpold1', resourcePackOldVersion, 'application/json');
route('/v2/project/majoronly', { id: 'MAJORONLY', slug: 'majoronly', title: 'Major Only', description: 'Declares only major game version 1.0', project_type: 'mod' }, 'application/json');
route('/v2/project/MAJORONLY', { id: 'MAJORONLY', slug: 'majoronly', title: 'Major Only', description: 'Declares only major game version 1.0', project_type: 'mod' }, 'application/json');
route('/v2/project/MAJORONLY/version', [majorOnlyVersion, majorOnlyOldVersion], 'application/json');
route('/v2/version/majoronly-old', majorOnlyOldVersion, 'application/json');
route('/data/AANobbMI/sodium-1.0.0.jar', sodiumReleaseJar);
route('/data/AANobbMI/sodium-1.1.0-beta.jar', sodiumBetaJar);
route('/data/P7dR8mSH/fabric-api-0.1.0.jar', fabricApiJar);
route('/data/BETAONLY/betaonly-1.0.jar', betaOnlyJar);
route('/data/NICERP/nicerp.zip', resourcePackZip);

// ---- 正版登录（Microsoft 设备码 / Xbox Live / XSTS / Minecraft 服务）模拟路由 ----
const liveProfile = { id: '11111111222233334444555555555555', name: 'LivePlayer', skins: [{ id: 's1', state: 'ACTIVE', url: 'https://textures.minecraft.net/texture/live' }] };
type PostHandler = (body: string, headers: http.IncomingHttpHeaders) => { status?: number; body: object | string };
const postRoutes = new Map<string, PostHandler>();
postRoutes.set('/consumers/oauth2/v2.0/devicecode', (body) => {
  const form = new URLSearchParams(body);
  if (form.get('client_id') !== 'integration-client') {
    return { status: 401, body: { error: 'unauthorized_client', error_description: "AADSTS700016: Application with identifier 'unknown' was not found in the directory 'consumers'." } };
  }
  return {
    status: 200,
    body: { device_code: 'integration-device-code', user_code: 'INTG-CODE', verification_uri: 'https://www.microsoft.com/link', expires_in: 900, interval: 1 },
  };
});
postRoutes.set('/consumers/oauth2/v2.0/token', (body) => {
  const form = new URLSearchParams(body);
  if (form.get('grant_type') === 'refresh_token') {
    return { status: 200, body: { access_token: 'ms-access-it-2', refresh_token: 'ms-refresh-it-2', expires_in: 3600, token_type: 'Bearer' } };
  }
  return { status: 200, body: { access_token: 'ms-access-it', refresh_token: 'ms-refresh-it', expires_in: 3600, token_type: 'Bearer', scope: 'XboxLive.signin offline_access' } };
});
postRoutes.set('/user/authenticate', () => ({ status: 200, body: { Token: 'xbl-it', DisplayClaims: { xui: [{ uhs: 'uhs-it', xid: '2535' }] } } }));
postRoutes.set('/xsts/authorize', () => ({ status: 200, body: { Token: 'xsts-it', DisplayClaims: { xui: [{ uhs: 'uhs-it', xid: '2535' }] } } }));
postRoutes.set('/authentication/login_with_xbox', (body) => {
  const parsed = JSON.parse(body) as { identityToken?: string };
  if (parsed.identityToken !== 'XBL3.0 x=uhs-it;xsts-it') return { status: 400, body: { errorMessage: 'bad identity token' } };
  return { status: 200, body: { access_token: 'mc-live-token-abc123', expires_in: 86400, token_type: 'Bearer' } };
});
route('/entitlements/mcstore', { items: [{ name: 'game_minecraft' }, { name: 'product_minecraft' }] }, 'application/json');
route('/minecraft/profile', liveProfile, 'application/json');

let server: http.Server;
let baseUrl = '';
let tmpRoot = '';
let ctx: LauncherContext;
const downloadLog: string[] = [];

/** 把所有外部主机的请求重写到本地测试服务器（仅按 pathname 路由） */
const routingFetch: FetchLike = async (url, init) => {
  const parsed = new URL(url);
  downloadLog.push(parsed.pathname);
  const local = `${baseUrl}${parsed.pathname}${parsed.search}`;
  return (await fetch(local, init as RequestInit)) as unknown as Awaited<ReturnType<FetchLike>>;
};

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'POST' && postRoutes.has(parsed.pathname)) {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const handler = postRoutes.get(parsed.pathname)!;
        const result = handler(Buffer.concat(chunks).toString('utf8'), req.headers);
        res.writeHead(result.status ?? 200, { 'content-type': 'application/json' });
        res.end(typeof result.body === 'string' ? result.body : JSON.stringify(result.body));
      });
      return;
    }
    const entry = routes.get(parsed.pathname);
    if (!entry) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end(`not routed: ${parsed.pathname}`);
      return;
    }
    res.writeHead(entry.status ?? 200, { 'content-type': entry.contentType ?? 'application/octet-stream' });
    res.end(entry.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  baseUrl = `http://127.0.0.1:${address.port}`;
  tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-integration-'));
  ctx = await LauncherContext.open({
    dataDir: tmpRoot,
    fetchImpl: routingFetch,
    platform: detectPlatform({ os: 'windows', arch: 'x64', osVersion: '10.0.19045' }),
    launcherVersion: '0.1.0-test',
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await fsp.rm(tmpRoot, { recursive: true, force: true });
});

describe('端到端：解析 → 安装 → 校验修复 → 共享存储 → 重建索引 → dry-run 启动', () => {
  it('1. 创建 Fabric Profile 并解析锁文件', async () => {
    const profile = await ctx.createProfile({ name: 'E2E Fabric', id: 'e2e', minecraft: '1.0-test', loaderType: 'fabric' });
    const lock = profile.locked!;
    expect(lock.loader.type).toBe('fabric');
    expect(lock.loader.version).toBe('0.1.0');
    expect(lock.loader.effectiveVersionId).toBe('fabric-loader-0.1.0-1.0-test');
    expect(lock.loader.mainClass).toBe('net.fabricmc.loader.impl.launch.knot.KnotClient');
    expect(lock.loader.profileSha1).toMatch(/^[0-9a-f]{40}$/);
    expect(lock.minecraft.versionJsonSha1).toBe(versionJsonSha1);
    expect(lock.minecraft.assetIndex).toMatchObject({ id: 'test-assets', sha1: assetIndexSha1 });
    expect(lock.minecraft.java).toEqual({ component: 'java-runtime-epsilon', majorVersion: 25 });
    // 本平台（Windows x64）只应解析到 Windows 的 natives 分类器库
    expect(lock.libraries.map((l) => l.name)).toEqual([
      'com.example:plain:1.0',
      'com.example:nat:1.0:natives-windows',
      'legacy:nat:2.0',
      'net.fabricmc:fabric-loader:0.1.0',
    ]);
    expect(lock.libraries[3]).toMatchObject({ source: 'loader', sha1: fabricLoaderSha1 });
    expect(lock.natives).toHaveLength(1);
    expect(lock.natives[0]).toMatchObject({ name: 'legacy:nat:2.0', isNativeExtract: true });
    expect(lock.natives[0]!.path).toContain('natives-windows-64');
    expect(lock.logging?.sha1).toBe(logSha1);

    // 磁盘上的锁文件人类可读
    const rawText = await fsp.readFile(path.join(tmpRoot, 'profiles', 'e2e.json'), 'utf8');
    expect(rawText).toContain('\n  "name": "E2E Fabric",');
    expect(JSON.parse(rawText).locked.loader.version).toBe('0.1.0');
  });

  it('2. 只指定模组名（sodium）时自动选出匹配的 release 版本并解析必需依赖', async () => {
    const profile = await ctx.addRequirement('e2e', 'mod', { source: 'modrinth', project: 'sodium' });
    expect(profile.mods).toEqual([{ source: 'modrinth', project: 'sodium', mode: 'auto' }]);
    const mods = profile.locked!.mods;
    expect(mods.map((m) => m.project)).toEqual(['sodium', 'fabric-api']);
    expect(mods[0]).toMatchObject({
      title: 'Sodium',
      versionId: 'sodrel1',
      versionNumber: 'mc1.0-test-1.0.0',
      versionType: 'release',
      filename: 'sodium-1.0.0.jar',
      sha1: sodiumReleaseSha1,
      mode: 'auto',
      projectId: 'AANobbMI',
    });
    expect(mods[1]).toMatchObject({ project: 'fabric-api', dependencyOf: 'sodium', versionId: 'fapi1' });
  });

  it('3. 资源包按 MC 版本匹配（不按加载器过滤）', async () => {
    const profile = await ctx.addRequirement('e2e', 'resourcepack', { source: 'modrinth', project: 'nicerp' });
    expect(profile.locked!.resourcepacks).toHaveLength(1);
    expect(profile.locked!.resourcepacks[0]).toMatchObject({ project: 'nicerp', filename: 'nicerp.zip', sha1: resourcePackSha1 });
  });

  it('4. 只有 beta 版本的模组默认解析失败并给出可读建议；手动覆盖为具体版本后成功', async () => {
    await expect(ctx.addRequirement('e2e', 'mod', { source: 'modrinth', project: 'betaonly' })).rejects.toMatchObject({
      code: 'NO_RELEASE_VERSION',
    });
    // 需求已保存但锁文件失效
    let profile = await ctx.getProfile('e2e');
    expect(profile.mods.map((m) => m.project)).toEqual(['sodium', 'betaonly']);
    expect(profile.locked).toBeUndefined();

    // 手动覆盖前，列出全部版本（供 UI 展开手动覆盖）；beta 版本匹配当前 Profile
    const dto = await ctx.listProjectVersions({ source: 'modrinth', project: 'betaonly', mcVersion: '1.0-test', loader: 'fabric' });
    expect(dto.versions.map((v) => [v.versionId, v.versionType, v.matchesProfile])).toEqual([['betaonly-v1', 'beta', true]]);

    profile = await ctx.setRequirementOverride('e2e', 'mod', 1, { mode: 'pinned', versionId: 'betaonly-v1', versionNumber: '1.0-beta' });
    const pinned = profile.mods[1]!;
    expect(pinned).toMatchObject({ project: 'betaonly', mode: 'pinned', pinnedVersionId: 'betaonly-v1', pinnedVersionNumber: '1.0-beta' });
    const locked = profile.locked!.mods.find((m) => m.project === 'betaonly')!;
    expect(locked).toMatchObject({ versionId: 'betaonly-v1', versionNumber: '1.0-beta', versionType: 'beta', mode: 'pinned' });
    // 用户显式声明的模组在前，自动解析出的必需依赖追加在后
    expect(profile.locked!.mods.map((m) => m.project)).toEqual(['sodium', 'betaonly', 'fabric-api']);

    // sodium 的版本列表中 release 与 beta 都匹配当前 Profile，旧 MC 版本不匹配；最新的 beta 排在前面
    const sodiumList = await ctx.listProjectVersions({ source: 'modrinth', project: 'sodium', mcVersion: '1.0-test', loader: 'fabric' });
    expect(sodiumList.versions.map((v) => [v.versionId, v.matchesProfile])).toEqual([
      ['sodbeta1', true],
      ['sodrel1', true],
      ['sodold1', false],
    ]);
  });

  it('5. 项目类型不匹配与重复添加给出可读错误；加载器版本不兼容校验生效', async () => {
    await expect(ctx.addRequirement('e2e', 'mod', { source: 'modrinth', project: 'nicerp' })).rejects.toMatchObject({
      code: 'PROJECT_TYPE_MISMATCH',
    });
    // 移除错误的条目后重新解析成功
    const profile = await ctx.removeRequirement('e2e', 'mod', 2);
    expect(profile.mods.map((m) => m.project)).toEqual(['sodium', 'betaonly']);
    expect(profile.locked).toBeDefined();

    await expect(ctx.addRequirement('e2e', 'mod', { source: 'modrinth', project: 'sodium' })).rejects.toMatchObject({
      code: 'DUPLICATE_REQUIREMENT',
    });

    // 选择不存在的 Fabric 加载器版本：给出兼容性错误并保留已保存的配置（锁文件失效）
    await expect(ctx.updateProfile('e2e', { loader: { type: 'fabric', version: '9.9.9' } })).rejects.toMatchObject({
      code: 'LOADER_INCOMPATIBLE',
    });
    const failed = await ctx.getProfile('e2e');
    expect(failed.loader.version).toBe('9.9.9');
    expect(failed.locked).toBeUndefined();
    // 恢复正确版本
    const restored = await ctx.updateProfile('e2e', { loader: { type: 'fabric', version: '0.1.0' } });
    expect(restored.locked?.loader.version).toBe('0.1.0');
  });

  it('6. 安装：下载入库、物化实例、清理与进度事件', async () => {
    downloadLog.length = 0;
    const phases = new Set<string>();
    const snapshots: { phase: string; done?: number; total?: number }[] = [];
    const report = await ctx.installProfile('e2e', {
      onProgress: (p) => {
        phases.add(p.phase);
        snapshots.push({ phase: p.phase, done: p.done, total: p.total });
      },
    });
    expect(report.strategy).toBe('copy');
    expect(report.totalFiles).toBe(14); // 1 client + 5 libs (4 classpath + 1 legacy native) + 1 log + 1 index + 2 assets + 3 mods + 1 rp
    // 资源索引在解析阶段已经入库，因此安装阶段 13 个新下载 + 1 个复用
    expect(report.downloaded).toBe(13);
    expect(report.skipped).toBe(1);
    expect(report.materialized).toBe(14);
    expect([...phases]).toEqual(expect.arrayContaining(['game', 'libraries', 'assets', 'mods', 'materialize', 'done']));
    // 进度条在每个阶段都应有总数
    expect(snapshots.some((s) => s.phase === 'assets' && s.total === 2 && s.done === 2)).toBe(true);
    expect(snapshots.some((s) => s.phase === 'game' && s.total === 3)).toBe(true);
    expect(snapshots.some((s) => s.phase === 'libraries' && s.total === 5)).toBe(true);
    expect(snapshots.some((s) => s.phase === 'mods' && s.total === 4)).toBe(true);
    expect(snapshots.some((s) => s.phase === 'materialize' && s.total === 14 && s.done === 14)).toBe(true);
    // 未解析到任何非本地地址
    const inst = path.join(tmpRoot, 'instances', 'e2e');
    expect(await fsp.readFile(path.join(inst, 'versions', '1.0-test', '1.0-test.jar'))).toEqual(clientJar);
    expect(await fsp.readFile(path.join(inst, 'libraries', 'com', 'example', 'plain', '1.0', 'plain-1.0.jar'))).toEqual(plainLib);
    expect(await fsp.readFile(path.join(inst, 'libraries', 'net', 'fabricmc', 'fabric-loader', '0.1.0', 'fabric-loader-0.1.0.jar'))).toEqual(fabricLoaderJar);
    expect(await fsp.readFile(path.join(inst, 'libraries', 'legacy', 'nat', '2.0', 'nat-2.0-natives-windows-64.jar'))).toEqual(legacyNativeZip);
    expect(await fsp.readFile(path.join(inst, 'assets', 'objects', asset1Sha1.slice(0, 2), asset1Sha1))).toEqual(asset1);
    expect(await fsp.readFile(path.join(inst, 'assets', 'indexes', 'test-assets.json'))).toEqual(assetIndexBytes);
    expect(await fsp.readFile(path.join(inst, 'log4j2.xml'))).toEqual(logConfig);
    expect(await fsp.readFile(path.join(inst, 'mods', 'sodium-1.0.0.jar'))).toEqual(sodiumReleaseJar);
    expect(await fsp.readFile(path.join(inst, 'mods', 'fabric-api-0.1.0.jar'))).toEqual(fabricApiJar);
    expect(await fsp.readFile(path.join(inst, 'mods', 'betaonly-1.0.jar'))).toEqual(betaOnlyJar);
    expect(await fsp.readFile(path.join(inst, 'resourcepacks', 'nicerp.zip'))).toEqual(resourcePackZip);

    // 实例副本与资源库对象不共享 inode（默认复制策略）
    const casPath = path.join(tmpRoot, 'library', 'objects', sodiumReleaseSha1.slice(0, 2), sodiumReleaseSha1);
    const [instStat, casStat] = await Promise.all([
      fsp.stat(path.join(inst, 'mods', 'sodium-1.0.0.jar'), { bigint: true }),
      fsp.stat(casPath, { bigint: true }),
    ]);
    expect(instStat.ino).not.toBe(casStat.ino);

    const marker = JSON.parse(await fsp.readFile(path.join(inst, '.lumen', 'materialization.json'), 'utf8'));
    expect(marker.strategy).toBe('copy');

    // 引用计数：仅展示用
    const stats = await ctx.libraryStats();
    expect(stats.totalObjects).toBeGreaterThanOrEqual(13);
    const sodiumEntry = stats.entries.find((e) => e.hash === sodiumReleaseSha1)!;
    expect(sodiumEntry.kind).toBe('mod');
    expect(sodiumEntry.usageCount).toBe(1);
    expect(sodiumEntry.profiles).toEqual([{ id: 'e2e', name: 'E2E Fabric' }]);
    expect(stats.entries.find((e) => e.hash === asset1Sha1)?.usageCount).toBe(1);
    expect(stats.entries.find((e) => e.hash === asset2Sha1)?.usageCount).toBe(1);

    // 再次安装：全部跳过且无需重新物化
    const second = await ctx.installProfile('e2e');
    expect(second.downloaded).toBe(0);
    expect(second.skipped).toBe(14);
    expect(second.materialized).toBe(0);
  });

  it('7. 实例校验通过（使用 stat 缓存，无需重复哈希）', async () => {
    const report = await ctx.validateInstance('e2e');
    expect(report.ok).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.checked).toBe(14);
    expect(report.hashed).toBe(0);
    expect(report.strategy).toBe('copy');
  });

  it('8. 篡改/删除/多余文件与损坏的资源库对象都会被启动前校验发现并修复', async () => {
    const inst = path.join(tmpRoot, 'instances', 'e2e');
    // a) 同大小篡改模组文件
    await fsp.writeFile(path.join(inst, 'mods', 'sodium-1.0.0.jar'), Buffer.alloc(sodiumReleaseJar.length, 0x58));
    // b) 删除一个资源对象文件
    const assetPath = path.join(inst, 'assets', 'objects', asset1Sha1.slice(0, 2), asset1Sha1);
    await fsp.rm(assetPath);
    // c) 在 mods 中放入多余文件
    await fsp.writeFile(path.join(inst, 'mods', 'extra-manual.jar'), 'manual mod');
    // d) 破坏资源库里的 asset2 对象（同大小垃圾内容）
    const casAsset2 = path.join(tmpRoot, 'library', 'objects', asset2Sha1.slice(0, 2), asset2Sha1);
    await fsp.writeFile(casAsset2, Buffer.alloc(asset2.length, 0x59));
    await fsp.rm(path.join(inst, 'assets', 'objects', asset2Sha1.slice(0, 2), asset2Sha1));

    const before = await ctx.validateInstance('e2e');
    expect(before.ok).toBe(false);
    const reasons = new Map(before.issues.map((i) => [i.path, i.reason]));
    expect(reasons.get('mods/sodium-1.0.0.jar')).toBe('hash-mismatch');
    expect(reasons.get(`assets/objects/${asset1Sha1.slice(0, 2)}/${asset1Sha1}`)).toBe('missing');
    expect(reasons.get(`assets/objects/${asset2Sha1.slice(0, 2)}/${asset2Sha1}`)).toBe('missing');
    expect(reasons.get('mods/extra-manual.jar')).toBe('extra-file');

    const progress: string[] = [];
    const ensured = await ctx.installer.ensureInstance('e2e', { onProgress: (p) => progress.push(String(p.phase)) });
    expect(ensured.repaired).toBe(4);
    expect(ensured.validation.ok).toBe(true);
    expect(progress).toContain('repair');
    // 修复结果
    expect(await fsp.readFile(path.join(inst, 'mods', 'sodium-1.0.0.jar'))).toEqual(sodiumReleaseJar);
    expect(await fsp.readFile(assetPath)).toEqual(asset1);
    expect(await fsp.readFile(path.join(inst, 'assets', 'objects', asset2Sha1.slice(0, 2), asset2Sha1))).toEqual(asset2);
    expect(await fsp.readFile(casAsset2)).toEqual(asset2); // 资源库损坏对象已重新下载覆盖
    await expect(fsp.access(path.join(inst, 'mods', 'extra-manual.jar'))).rejects.toThrow();
  });

  it('9. 实验性共享存储：开启后使用硬链接，关闭后恢复真实副本', async () => {
    const inst = path.join(tmpRoot, 'instances', 'e2e');
    const modPath = path.join(inst, 'mods', 'sodium-1.0.0.jar');
    const casPath = path.join(tmpRoot, 'library', 'objects', sodiumReleaseSha1.slice(0, 2), sodiumReleaseSha1);

    // 开关未开启时，即使配置选择 shared 仍走复制
    await ctx.updateProfile('e2e', { storage: { strategy: 'shared' } });
    let profile = await ctx.getProfile('e2e');
    expect(ctx.storageInfo(profile).effective).toEqual({ id: 'copy' });
    expect(ctx.storageInfo(profile).note).toContain('实验性开关未开启');
    let report = await ctx.validateInstance('e2e');
    expect(report.ok).toBe(true);

    // 开启实验性开关：需要重新物化为共享链接
    await ctx.updateConfig({ experimentalSharedStorage: true });
    profile = await ctx.getProfile('e2e');
    expect(ctx.storageInfo(profile).effective).toEqual({ id: 'shared', method: 'hardlink' });
    report = await ctx.validateInstance('e2e');
    expect(report.ok).toBe(false);
    expect(report.issues.every((i) => i.reason === 'not-materialized')).toBe(true);
    expect(report.issues).toHaveLength(14);
    const ensured = await ctx.installer.ensureInstance('e2e');
    expect(ensured.validation.ok).toBe(true);
    expect(ensured.validation.strategy).toBe('shared-hardlink');
    const [instStat, casStat] = await Promise.all([fsp.stat(modPath, { bigint: true }), fsp.stat(casPath, { bigint: true })]);
    expect(instStat.ino).toBe(casStat.ino);

    // 关闭实验性开关：回到复制策略，必须替换为真实副本，避免影响资源库
    await ctx.updateConfig({ experimentalSharedStorage: false });
    profile = await ctx.getProfile('e2e');
    expect(ctx.storageInfo(profile).effective).toEqual({ id: 'copy' });
    report = await ctx.validateInstance('e2e');
    expect(report.ok).toBe(false);
    const ensuredCopy = await ctx.installer.ensureInstance('e2e');
    expect(ensuredCopy.validation.ok).toBe(true);
    const [instStat2, casStat2] = await Promise.all([fsp.stat(modPath, { bigint: true }), fsp.stat(casPath, { bigint: true })]);
    expect(instStat2.ino).not.toBe(casStat2.ino);
    expect(await fsp.readFile(modPath)).toEqual(sodiumReleaseJar);
  });

  it('10. 重建索引：修复展示计数、发现孤儿对象，但绝不删除任何资源', async () => {
    // 放入一个不在索引中的孤儿对象（内容与哈希匹配）
    const orphanData = text('orphan object bytes');
    const orphanSha1 = sha1(orphanData);
    const orphanPath = path.join(tmpRoot, 'library', 'objects', orphanSha1.slice(0, 2), orphanSha1);
    await fsp.mkdir(path.dirname(orphanPath), { recursive: true });
    await fsp.writeFile(orphanPath, orphanData);
    // 再放入一个损坏对象（文件名与内容不匹配）
    const corruptData = text('not matching its file name');
    const fakeSha1 = 'e'.repeat(40);
    const corruptPath = path.join(tmpRoot, 'library', 'objects', 'ee', fakeSha1);
    await fsp.mkdir(path.dirname(corruptPath), { recursive: true });
    await fsp.writeFile(corruptPath, corruptData);

    // 破坏展示计数（清空 usage）
    await ctx.library.saveUsage({ computedAt: new Date(0).toISOString(), usage: {} });
    expect((await ctx.libraryStats()).entries.find((e) => e.hash === sodiumReleaseSha1)?.usageCount).toBe(0);

    const result = await ctx.rebuildIndex();
    expect(result.rebuild.added).toBe(2);
    expect(result.rebuild.corrupted).toContain(fakeSha1);
    // 不删除任何文件
    expect(await fsp.readFile(orphanPath)).toEqual(orphanData);
    expect(await fsp.readFile(corruptPath)).toEqual(corruptData);
    const stats = await ctx.libraryStats();
    expect(stats.entries.find((e) => e.hash === sodiumReleaseSha1)?.usageCount).toBe(1);
    expect(stats.entries.find((e) => e.hash === orphanSha1)).toMatchObject({ kind: 'other', usageCount: 0, verified: true });
    expect(stats.entries.find((e) => e.hash === fakeSha1)).toMatchObject({ verified: false, usageCount: 0 });
    // 被重建索引发现的孤儿/损坏对象仍保留在磁盘上（只修复展示，不清理）
    expect(stats.totalObjects).toBe(result.rebuild.scanned);
  });

  it('11. dry-run 启动：构建完整命令、解压旧版 natives、支持分辨率覆盖', async () => {
    const javas = await ctx.detectJavas();
    if (!javas.some((j) => j.major === 25)) {
      // 本机没有 Java 25 时跳过（正常开发机由 JavaService 自动下载运行时，但单测不访问外网）
      return;
    }
    // 设置覆盖项：分辨率与额外 JVM 参数（不触发重新解析）
    await ctx.updateProfile('e2e', { resolution: { width: 854, height: 480 }, java: { extraArgs: ['-XX:+UseG1GC'], minMemoryMb: 256, maxMemoryMb: 1024 } });
    const logs: string[] = [];
    const handle = await ctx.launchProfile('e2e', { dryRun: true, onLog: (line) => logs.push(line) });
    expect(handle.dryRun).toBe(true);
    const cmd = handle.command;
    expect(cmd[0]).toMatch(/java(\.exe)?$/i);
    expect(cmd).toContain('-Xms256m');
    expect(cmd).toContain('-Xmx1024m');
    expect(cmd).toContain('-XX:+UseG1GC');
    expect(cmd).toContain('net.fabricmc.loader.impl.launch.knot.KnotClient');
    expect(cmd).toContain('-Dminecraft.launcher.brand=lumen-launcher');
    expect(cmd).toContain('-DFabricMcEmu= net.minecraft.client.main.Main ');
    const inst = path.join(tmpRoot, 'instances', 'e2e');
    expect(cmd).toContain(`-Djava.library.path=${path.join(inst, 'natives')}/java`);
    expect(cmd).toContain('-Dlog4j.configurationFile=' + path.join(inst, 'log4j2.xml'));
    const cpIndex = cmd.indexOf('-cp');
    const classpath = cmd[cpIndex + 1]!.split(';');
    expect(classpath).toHaveLength(5); // 4 个 classpath 库 + 客户端 jar
    expect(classpath[classpath.length - 1]).toBe(path.join(inst, 'versions', '1.0-test', '1.0-test.jar'));
    expect(classpath.some((p) => p.endsWith('nat-1.0-natives-windows.jar'))).toBe(true);
    // 旧版 natives jar 已解压到 natives/java，且排除了 META-INF
    expect(await fsp.readFile(path.join(inst, 'natives', 'java', 'lwjgl64.dll'), 'utf8')).toBe('mock dll');
    await expect(fsp.access(path.join(inst, 'natives', 'java', 'META-INF'))).rejects.toThrow();
    // 游戏参数
    const arg = (flag: string) => cmd[cmd.indexOf(flag) + 1];
    expect(arg('--username')).toBe('Player');
    expect(arg('--version')).toBe('fabric-loader-0.1.0-1.0-test');
    expect(arg('--gameDir')).toBe(inst);
    expect(arg('--assetsDir')).toBe(path.join(inst, 'assets'));
    expect(arg('--assetIndex')).toBe('test-assets');
    expect(arg('--versionType')).toBe('release');
    expect(arg('--width')).toBe('854');
    expect(arg('--height')).toBe('480');
    expect(arg('--uuid')).toMatch(/^[0-9a-f-]{36}$/);
    expect(logs.some((l) => l.includes('使用 Java 25'))).toBe(true);
  });

  it('12. 自定义实例目录：更改后在新的目录物化，恢复默认后回到 instances/<id>', async () => {
    const customDir = path.join(tmpRoot, 'custom-game-dir');
    const updated = await ctx.updateProfile('e2e', { instanceDir: customDir });
    expect(updated.instanceDir).toBe(customDir);
    expect(updated.locked).toBeDefined(); // 非结构性修改：锁文件保留
    expect(await ctx.getInstanceDir('e2e')).toBe(path.resolve(customDir));

    const ensured = await ctx.installer.ensureInstance('e2e');
    expect(ensured.repaired).toBe(14);
    expect(ensured.validation.ok).toBe(true);
    expect(await fsp.readFile(path.join(customDir, 'mods', 'sodium-1.0.0.jar'))).toEqual(sodiumReleaseJar);
    expect(await fsp.readFile(path.join(customDir, 'assets', 'objects', asset1Sha1.slice(0, 2), asset1Sha1))).toEqual(asset1);
    expect((await ctx.validateInstance('e2e')).ok).toBe(true);

    // 恢复默认目录：默认实例目录中的文件仍然完整
    const restored = await ctx.updateProfile('e2e', { instanceDir: null });
    expect(restored.instanceDir).toBeUndefined();
    expect(await ctx.getInstanceDir('e2e')).toBe(path.join(tmpRoot, 'instances', 'e2e'));
    expect((await ctx.validateInstance('e2e')).ok).toBe(true);
  });

  it('13. 资源库目录：拒绝当前资源库的子目录；迁移并切换根目录；切回默认目录', async () => {
    const libRoot = path.join(tmpRoot, 'library');
    const before = await ctx.libraryStats();
    await expect(ctx.switchLibraryDir({ newDir: path.join(libRoot, 'nested'), migrate: false })).rejects.toMatchObject({ code: 'LIBRARY_DIR_INVALID' });

    const movedDir = path.join(tmpRoot, 'library-on-other-disk');
    const progressPhases: string[] = [];
    const moved = await ctx.switchLibraryDir({ newDir: movedDir, migrate: true, hooks: { onProgress: (p) => progressPhases.push(String(p.phase)), jobId: 'move-lib' } });
    expect(moved.migrated).toBe(true);
    expect(moved.files).toBeGreaterThan(14);
    expect(progressPhases).toContain('library');
    expect(ctx.config.libraryDir).toBe(path.resolve(movedDir));
    expect(ctx.library.root).toBe(path.resolve(movedDir));
    expect(await ctx.library.hasObject(sodiumReleaseSha1)).toBe(true);
    expect(await ctx.library.verifyObject(sodiumReleaseSha1)).toBe(true);
    const after = await ctx.libraryStats();
    expect(after.totalObjects).toBe(before.totalObjects);
    expect(after.entries.find((e) => e.hash === sodiumReleaseSha1)?.usageCount).toBe(1);
    // 旧目录不被删除
    expect(await fsp.readFile(path.join(libRoot, 'objects', sodiumReleaseSha1.slice(0, 2), sodiumReleaseSha1))).toEqual(sodiumReleaseJar);
    // 切回默认目录
    const back = await ctx.switchLibraryDir({ newDir: null, migrate: true });
    expect(back.migrated).toBe(true);
    expect(ctx.config.libraryDir).toBeNull();
    expect(ctx.library.root).toBe(path.join(tmpRoot, 'library'));
    expect(await ctx.library.hasObject(sodiumReleaseSha1)).toBe(true);
    expect((await ctx.validateInstance('e2e')).ok).toBe(true);
  });

  it('14. 正版账号：设备码登录 → 保存账号 → 以正版令牌 dry-run 启动且日志不泄露令牌', async () => {
    await expect(ctx.authService.startDeviceCode()).rejects.toMatchObject({ code: 'MSA_CLIENT_ID_MISSING' });
    await ctx.updateConfig({ auth: { msClientId: 'integration-client' }, account: { type: 'microsoft' } });
    let seenCode = '';
    const statuses: string[] = [];
    const account = await ctx.authService.loginWithDeviceCode({
      onDeviceCode: (info) => {
        seenCode = info.userCode;
      },
      onStatus: (line) => statuses.push(line),
      expected: { name: 'liveplayer', uuid: '11111111-2222-3333-4444-555555555555' },
    });
    expect(seenCode).toBe('INTG-CODE');
    expect(account).toMatchObject({ name: 'LivePlayer', uuid: '11111111-2222-3333-4444-555555555555', xuid: '2535', skinUrl: 'https://textures.minecraft.net/texture/live' });
    expect(statuses.length).toBeGreaterThanOrEqual(2);

    const accountsRaw = await fsp.readFile(path.join(tmpRoot, 'accounts.json'), 'utf8');
    const accountsFile = JSON.parse(accountsRaw);
    expect(accountsFile.activeAccountId).toBe('11111111-2222-3333-4444-555555555555');
    expect(accountsFile.accounts[0].refreshToken).toBe('plain:ms-refresh-it');

    const logs: string[] = [];
    const handle = await ctx.launchProfile('e2e', { dryRun: true, onLog: (line) => logs.push(line) });
    const arg = (flag: string) => handle.command[handle.command.indexOf(flag) + 1];
    expect(arg('--username')).toBe('LivePlayer');
    expect(arg('--uuid')).toBe('11111111-2222-3333-4444-555555555555');
    expect(arg('--accessToken')).toBe('mc-live-token-abc123');
    const joined = logs.join('\n');
    expect(joined).toContain('使用正版账号 LivePlayer');
    expect(joined).not.toContain('mc-live-token-abc123');

    // 切回离线账号：恢复离线 UUID 与占位令牌
    await ctx.updateConfig({ account: { type: 'offline' } });
    const offline = await ctx.launchProfile('e2e', { dryRun: true });
    expect(offline.command[offline.command.indexOf('--username') + 1]).toBe('Player');
    expect(offline.command[offline.command.indexOf('--accessToken') + 1]).toBe('0');
    await ctx.updateConfig({ account: { type: 'microsoft' } });
  });

  it('15. 大版本匹配与手动强制覆盖：26.4 族兼容、资源包/模组任意版本可强制覆盖并记录 forceReasons', async () => {
    // 模组只声明大版本族 1.0（目标 1.0-test）→ 自动匹配成功且不产生 forceReasons
    const major = await ctx.createProfile({
      name: 'Major Match',
      id: 'major-match',
      minecraft: '1.0-test',
      loaderType: 'fabric',
      mods: [{ source: 'modrinth', project: 'majoronly', mode: 'auto', channel: 'release' }],
    });
    expect(major.locked!.mods).toHaveLength(1);
    expect(major.locked!.mods[0]).toMatchObject({ project: 'majoronly', versionId: 'majoronly-v1', mode: 'auto' });
    expect(major.locked!.mods[0]!.forceReasons).toBeUndefined();

    // 版本列表：大版本族匹配标记为 major；不匹配版本标记 none/loaderMatch=false 但仍返回供强制选择
    const dto = await ctx.listProjectVersions({ source: 'modrinth', project: 'majoronly', mcVersion: '1.0-test', loader: 'fabric' });
    expect(dto.versions.map((v) => [v.versionId, v.matchesProfile, v.matchLevel, v.loaderMatch])).toEqual([
      ['majoronly-v1', true, 'major', true],
      ['majoronly-old', false, 'none', false],
    ]);

    // 手动强制覆盖任意版本：模组（MC 与加载器都不匹配）仍成功解析，锁文件记录 forceReasons
    const forcedProfile = await ctx.setRequirementOverride('major-match', 'mod', 0, {
      mode: 'pinned',
      versionId: 'majoronly-old',
      versionNumber: '0.1-old',
    });
    const forcedMod = forcedProfile.locked!.mods.find((m) => m.versionId === 'majoronly-old')!;
    expect(forcedMod.forceReasons && forcedMod.forceReasons.length).toBe(2);
    expect(forcedMod.forceReasons!.join('；')).toContain('Minecraft 1.0-test');
    expect(forcedMod.forceReasons!.join('；')).toContain('fabric');

    // 资源包：NICERP 有精确版本与旧版本；自动仍选精确版本，手动可强制选择不匹配的旧版本包
    const rpDto = await ctx.listProjectVersions({ source: 'modrinth', project: 'nicerp', mcVersion: '1.0-test', kind: 'resourcepack' });
    expect(rpDto.versions.find((v) => v.versionId === 'rp1')).toMatchObject({ matchesProfile: true, matchLevel: 'exact', loaderMatch: true });
    expect(rpDto.versions.find((v) => v.versionId === 'rpold1')).toMatchObject({ matchesProfile: false, matchLevel: 'none', loaderMatch: true });

    const rpProfile = await ctx.createProfile({
      name: 'RP Force',
      id: 'rp-force',
      minecraft: '1.0-test',
      loaderType: 'fabric',
      resourcepacks: [{ source: 'modrinth', project: 'nicerp', mode: 'auto', channel: 'release' }],
    });
    expect(rpProfile.locked!.resourcepacks[0]!.versionId).toBe('rp1');
    const forcedRpProfile = await ctx.setRequirementOverride('rp-force', 'resourcepack', 0, { mode: 'pinned', versionId: 'rpold1', versionNumber: '0.9' });
    const forcedRp = forcedRpProfile.locked!.resourcepacks[0]!;
    expect(forcedRp).toMatchObject({ versionId: 'rpold1', versionNumber: '0.9', mode: 'pinned' });
    expect(forcedRp.forceReasons && forcedRp.forceReasons.length).toBe(1);
    expect(forcedRp.forceReasons!.join('；')).toContain('Minecraft 1.0-test');
  });
});
