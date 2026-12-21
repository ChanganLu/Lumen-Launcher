import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AccountStore,
  AuthService,
  DEFAULT_CONFIG,
  HttpClient,
  LauncherError,
  describeCommandForLog,
  formatUuid,
  offlineUuid,
  plainCipher,
  redactCommand,
  sanitizeConfig,
  type FetchLike,
  type LauncherConfig,
} from '../src/index';

// ---------- 模拟 Microsoft / Xbox Live / Minecraft 服务 ----------
interface MockState {
  deviceRoute: 'ok' | 'invalid_client' | 'expired' | 'declined';
  tokenPolls: number;
  tokenMode: 'pending-then-ok' | 'slow-then-ok' | 'ok';
  xstsMode: 'ok' | 'child';
  mcLoginMode: 'ok' | 'invalid_app';
  profileMissing: boolean;
  refreshMode: 'ok' | 'invalid_grant';
  counts: { devicecode: number; token: number; refresh: number; xbox: number; xsts: number; mcLogin: number; profile: number };
  lastDeviceForm: Record<string, string>;
  lastXboxBody: Record<string, unknown>;
  lastXstsBody: Record<string, unknown>;
  lastMcLoginBody: Record<string, unknown>;
  lastHeaders: Record<string, string>;
}

const neutralProfile = { id: '11111111222233334444555555555555', name: 'TestPlayer', skins: [{ id: 's1', state: 'ACTIVE', url: 'https://textures.minecraft.net/texture/test' }] };

let state: MockState;
let server: http.Server;
let baseUrl = '';
let tmpRoot = '';
let mcTokenCounter = 0;

function resetState(): void {
  state = {
    deviceRoute: 'ok',
    tokenPolls: 0,
    tokenMode: 'pending-then-ok',
    xstsMode: 'ok',
    mcLoginMode: 'ok',
    profileMissing: false,
    refreshMode: 'ok',
    counts: { devicecode: 0, token: 0, refresh: 0, xbox: 0, xsts: 0, mcLogin: 0, profile: 0 },
    lastDeviceForm: {},
    lastXboxBody: {},
    lastXstsBody: {},
    lastMcLoginBody: {},
    lastHeaders: {},
  };
  mcTokenCounter = 0;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const p = url.pathname;
      const auth = String(req.headers.authorization ?? '');
      state.lastHeaders = req.headers as Record<string, string>;
      const form = (): Record<string, string> => Object.fromEntries(new URLSearchParams(rawBody).entries());
      const bodyJson = (): Record<string, unknown> => {
        try {
          return JSON.parse(rawBody) as Record<string, unknown>;
        } catch {
          return {};
        }
      };

      if (p === '/consumers/oauth2/v2.0/devicecode' && req.method === 'POST') {
        state.counts.devicecode++;
        state.lastDeviceForm = form();
        if (state.deviceRoute === 'invalid_client') {
          return json(res, 401, {
            error: 'unauthorized_client',
            error_description: "AADSTS700016: Application with identifier 'bad' was not found in the directory 'consumers'. This can happen if the application has not been installed.",
            error_codes: [700016],
          });
        }
        return json(res, 200, {
          device_code: state.deviceRoute === 'expired' ? 'expired-code' : state.deviceRoute === 'declined' ? 'declined-code' : 'device-code-1',
          user_code: 'ABCD-EFGH',
          verification_uri: 'https://www.microsoft.com/link',
          expires_in: 900,
          interval: 1,
          message: 'To sign in, use a web browser to open the page https://www.microsoft.com/link and enter the code ABCD-EFGH.',
        });
      }

      if (p === '/consumers/oauth2/v2.0/token' && req.method === 'POST') {
        const f = form();
        if (f.grant_type === 'urn:ietf:params:oauth:grant-type:device_code') {
          state.counts.token++;
          if (f.device_code === 'expired-code') {
            return json(res, 400, { error: 'expired_token', error_description: 'AADSTS70019: Verification code expired.' });
          }
          if (f.device_code === 'declined-code') {
            return json(res, 400, { error: 'authorization_declined', error_description: 'The user declined.' });
          }
          state.tokenPolls++;
          if (state.tokenMode === 'pending-then-ok' && state.tokenPolls <= 2) {
            return json(res, 400, { error: 'authorization_pending', error_description: 'Waiting for user.' });
          }
          if (state.tokenMode === 'slow-then-ok' && state.tokenPolls === 1) {
            return json(res, 400, { error: 'slow_down', error_description: 'Slow down.' });
          }
          return json(res, 200, {
            access_token: 'ms-access-1',
            refresh_token: 'ms-refresh-1',
            expires_in: 3600,
            token_type: 'Bearer',
            scope: 'XboxLive.signin offline_access',
          });
        }
        if (f.grant_type === 'refresh_token') {
          state.counts.refresh++;
          if (state.refreshMode === 'invalid_grant' || f.refresh_token === 'revoked') {
            return json(res, 400, { error: 'invalid_grant', error_description: 'AADSTS70000: The provided grant has expired due to it being revoked.' });
          }
          return json(res, 200, {
            access_token: 'ms-access-2',
            refresh_token: 'ms-refresh-2',
            expires_in: 3600,
            token_type: 'Bearer',
            scope: 'XboxLive.signin offline_access',
          });
        }
        return json(res, 400, { error: 'unsupported_grant_type' });
      }

      if (p === '/user/authenticate' && req.method === 'POST') {
        state.counts.xbox++;
        state.lastXboxBody = bodyJson();
        return json(res, 200, { Token: 'xbl-token-1', DisplayClaims: { xui: [{ uhs: 'userhash-1', xid: '2535000000000001' }] } });
      }

      if (p === '/xsts/authorize' && req.method === 'POST') {
        state.counts.xsts++;
        state.lastXstsBody = bodyJson();
        if (state.xstsMode === 'child') {
          return json(res, 401, { XErr: 2148916238, Message: 'The account is a child account and needs to be added to a family.', Redirect: 'https://start.ui.xboxlive.com/AddChildToFamily' });
        }
        return json(res, 200, { Token: 'xsts-token-1', DisplayClaims: { xui: [{ uhs: 'userhash-1', xid: '2535000000000001' }] } });
      }

      if (p === '/authentication/login_with_xbox' && req.method === 'POST') {
        state.counts.mcLogin++;
        state.lastMcLoginBody = bodyJson();
        if (state.mcLoginMode === 'invalid_app') {
          return json(res, 403, { path: '/authentication/login_with_xbox', errorMessage: 'Invalid app registration, see https://aka.ms/AppRegInfo for more information' });
        }
        mcTokenCounter++;
        return json(res, 200, { access_token: `mc-access-${mcTokenCounter}`, expires_in: 86400, token_type: 'Bearer', username: neutralProfile.id });
      }

      if (p === '/entitlements/mcstore' && req.method === 'GET') {
        if (!/^Bearer mc-access-\d+$/.test(auth)) return json(res, 401, { error: 'Unauthorized' });
        return json(res, 200, { items: [{ name: 'game_minecraft', signature: 'x' }, { name: 'product_minecraft', signature: 'y' }] });
      }

      if (p === '/minecraft/profile' && req.method === 'GET') {
        state.counts.profile++;
        if (!/^Bearer mc-access-\d+$/.test(auth)) return json(res, 401, { error: 'Unauthorized' });
        if (state.profileMissing) return json(res, 404, { path: '/minecraft/profile', errorType: 'NOT_FOUND', error: 'NOT_FOUND' });
        return json(res, 200, neutralProfile);
      }

      json(res, 404, { error: 'not_routed', path: p });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(async () => {
  resetState();
  tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-auth-test-'));
});

afterEach(async () => {
  await fsp.rm(tmpRoot, { recursive: true, force: true });
});

const routingFetch: FetchLike = async (url, init) => {
  const parsed = new URL(url);
  const local = `${baseUrl}${parsed.pathname}${parsed.search}`;
  return (await fetch(local, init as RequestInit)) as unknown as Awaited<ReturnType<FetchLike>>;
};

function makeConfig(overrides?: { msClientId?: string; accountType?: 'offline' | 'microsoft'; offlineName?: string }): { get: () => LauncherConfig } {
  const config: LauncherConfig = sanitizeConfig({
    ...DEFAULT_CONFIG,
    auth: { msClientId: overrides?.msClientId ?? 'test-client-id' },
    account: { type: overrides?.accountType ?? 'offline', username: overrides?.offlineName ?? 'Steve' },
  });
  return { get: () => config };
}

function makeService(options?: { clientId?: string; accountType?: 'offline' | 'microsoft'; offlineName?: string; now?: () => number }): { service: AuthService; nowRef: { value: number } } {
  const http = new HttpClient({ mirror: 'official', fetchImpl: routingFetch, retries: 0, retryDelayMs: 1 });
  const nowRef = { value: options?.now ? options.now() : Date.parse('2026-12-21T12:00:00Z') };
  const configRef = makeConfig({ msClientId: options?.clientId, accountType: options?.accountType, offlineName: options?.offlineName });
  const service = new AuthService({
    dataDir: tmpRoot,
    http,
    config: configRef.get,
    sleepImpl: async () => undefined,
    now: options?.now ?? (() => nowRef.value),
  });
  return { service, nowRef };
}

describe('Microsoft 设备码登录：配置校验与错误处理', () => {
  it('缺少 Client ID 时拒绝发起登录并给出注册指引', async () => {
    const { service } = makeService({ clientId: '' });
    await expect(service.startDeviceCode()).rejects.toMatchObject({ code: 'MSA_CLIENT_ID_MISSING' });
    try {
      await service.startDeviceCode();
    } catch (error) {
      expect((error as LauncherError).suggestion).toContain('docs/MSA_LOGIN.md');
    }
    expect(state.counts.devicecode).toBe(0);
  });

  it('Client ID 无效（AADSTS700016）时给出可读错误', async () => {
    state.deviceRoute = 'invalid_client';
    const { service } = makeService();
    await expect(service.startDeviceCode()).rejects.toMatchObject({ code: 'MSA_CLIENT_ID_INVALID' });
    try {
      await service.startDeviceCode();
    } catch (error) {
      expect((error as LauncherError).message).toContain('Client ID 无效');
      expect((error as LauncherError).suggestion).toContain('公共客户端');
    }
  });

  it('设备码请求使用设备码范围并返回用户码与验证网址', async () => {
    const { service } = makeService();
    const info = await service.startDeviceCode();
    expect(info).toMatchObject({ userCode: 'ABCD-EFGH', verificationUri: 'https://www.microsoft.com/link', deviceCode: 'device-code-1' });
    expect(state.lastDeviceForm.client_id).toBe('test-client-id');
    expect(state.lastDeviceForm.scope).toBe('XboxLive.signin offline_access');
  });

  it('设备码过期与用户拒绝都有可读错误', async () => {
    state.deviceRoute = 'expired';
    const { service } = makeService();
    const expired = await service.startDeviceCode();
    await expect(service.completeDeviceLogin(expired)).rejects.toMatchObject({ code: 'MSA_CODE_EXPIRED' });

    state.deviceRoute = 'declined';
    const declined = await service.startDeviceCode();
    await expect(service.completeDeviceLogin(declined)).rejects.toMatchObject({ code: 'MSA_DECLINED' });
  });

  it('XSTS 错误码（未成年账户）映射为人类可读提示', async () => {
    state.xstsMode = 'child';
    const { service } = makeService();
    await expect(service.loginWithDeviceCode()).rejects.toMatchObject({ code: 'XSTS_XERR_2148916238' });
    state.xstsMode = 'ok';
    state.tokenMode = 'ok';
    try {
      await service.loginWithDeviceCode();
    } catch {
      /* expected first call consumed tokens; re-run with fresh state */
    }
    // 用一个新的服务实例重新触发（上一次已拿到 mc 令牌但 xsts 失败，无副作用）
    const second = makeService();
    await expect(second.service.loginWithDeviceCode()).resolves.toMatchObject({ name: 'TestPlayer' });
  });

  it('Minecraft 因 Client ID 未在白名单返回 403 Invalid app registration 时给出专门提示', async () => {
    state.mcLoginMode = 'invalid_app';
    const { service } = makeService();
    await expect(service.loginWithDeviceCode()).rejects.toMatchObject({ code: 'MC_APP_NOT_ALLOWLISTED' });
    try {
      await service.loginWithDeviceCode();
    } catch (error) {
      expect(error).toBeInstanceOf(LauncherError);
      expect((error as LauncherError).message).toContain('Invalid app registration');
      expect((error as LauncherError).message).toContain('Client ID');
      expect((error as LauncherError).suggestion).toContain('aka.ms/AppRegInfo');
    }
    // 失败时不应保存账号
    await expect(fsp.access(path.join(tmpRoot, 'accounts.json'))).rejects.toThrow();
  });

  it('未拥有 Minecraft 时给出 NOT_OWNED 可读错误', async () => {
    state.profileMissing = true;
    const { service } = makeService();
    await expect(service.loginWithDeviceCode()).rejects.toMatchObject({ code: 'MSA_NOT_OWNED' });
    try {
      await service.loginWithDeviceCode();
    } catch (error) {
      expect((error as LauncherError).suggestion).toContain('已购买 Minecraft Java 版');
    }
  });
});

describe('Microsoft 设备码完整链路', () => {
  it('轮询 pending/slow_down 后成功，完成 XBL→XSTS→Minecraft 令牌链、校验请求格式并保存账号', async () => {
    state.tokenMode = 'pending-then-ok';
    const { service } = makeService();
    const statuses: string[] = [];
    let deviceCodeSeen: string | undefined;
    const account = await service.loginWithDeviceCode({
      onDeviceCode: (info) => {
        deviceCodeSeen = info.userCode;
      },
      onStatus: (s) => statuses.push(s),
    });

    expect(deviceCodeSeen).toBe('ABCD-EFGH');
    expect(state.counts.token).toBe(3); // 2 次 pending + 1 次成功
    expect(account).toMatchObject({
      name: 'TestPlayer',
      uuid: '11111111-2222-3333-4444-555555555555',
      xuid: '2535000000000001',
      skinUrl: 'https://textures.minecraft.net/texture/test',
      hasRefreshToken: true,
    });
    expect(statuses[0]).toContain('等待');
    expect(statuses.some((s) => s.includes('Xbox Live'))).toBe(true);

    // Xbox Live 请求格式
    expect(state.lastXboxBody.RelyingParty).toBe('http://auth.xboxlive.com');
    expect(state.lastXboxBody.TokenType).toBe('JWT');
    expect((state.lastXboxBody.Properties as Record<string, unknown>).RpsTicket).toBe('d=ms-access-1');
    expect((state.lastXboxBody.Properties as Record<string, unknown>).AuthMethod).toBe('RPS');
    // XSTS 请求格式
    expect(state.lastXstsBody.RelyingParty).toBe('rp://api.minecraftservices.com/');
    expect((state.lastXstsBody.Properties as Record<string, unknown>).SandboxId).toBe('RETAIL');
    expect((state.lastXstsBody.Properties as Record<string, unknown>).UserTokens).toEqual(['xbl-token-1']);
    // Minecraft 登录 identityToken 格式
    expect(state.lastMcLoginBody.identityToken).toBe('XBL3.0 x=userhash-1;xsts-token-1');
    expect(state.counts.profile).toBe(1);

    // 账号文件：只保存密文令牌与公开身份，不包含密码/手机号等
    const raw = await fsp.readFile(path.join(tmpRoot, 'accounts.json'), 'utf8');
    const file = JSON.parse(raw);
    expect(file.activeAccountId).toBe('11111111-2222-3333-4444-555555555555');
    expect(file.accounts[0].refreshToken).toBe('plain:ms-refresh-1');
    expect(file.accounts[0].minecraftAccessToken).toBe('plain:mc-access-1');
    expect(file.accounts[0].name).toBe('TestPlayer');
    expect(raw).not.toContain('password');
  });

  it('slow_down 会增加轮询间隔并继续等待', async () => {
    state.tokenMode = 'slow-then-ok';
    const { service } = makeService();
    const account = await service.loginWithDeviceCode();
    expect(account.name).toBe('TestPlayer');
    expect(state.counts.token).toBe(2);
  });

  it('可选校验期望账号：匹配时通过，不匹配时报可读错误', async () => {
    const { service } = makeService();
    const ok = await service.loginWithDeviceCode({ expected: { name: 'testplayer', uuid: '11111111-2222-3333-4444-555555555555' } });
    expect(ok.uuid).toBe('11111111-2222-3333-4444-555555555555');

    const second = makeService();
    await expect(second.service.loginWithDeviceCode({ expected: { name: 'SomeoneElse' } })).rejects.toMatchObject({ code: 'MSA_ACCOUNT_MISMATCH' });
    const third = makeService();
    await expect(third.service.loginWithDeviceCode({ expected: { uuid: '99999999-9999-9999-9999-999999999999' } })).rejects.toMatchObject({ code: 'MSA_ACCOUNT_MISMATCH' });
  });

  it('取消登录（AbortSignal）后立即停止', async () => {
    state.tokenMode = 'pending-then-ok';
    const { service } = makeService();
    const controller = new AbortController();
    controller.abort();
    await expect(service.loginWithDeviceCode({ signal: controller.signal })).rejects.toMatchObject({ code: 'MSA_CANCELLED' });
  });
});

describe('账号存储、续期与启动凭据解析', () => {
  it('登录后的账号立即用于启动（无需刷新）；临近过期时自动用 refresh token 续期并轮换保存', async () => {
    state.tokenMode = 'ok';
    const { service, nowRef } = makeService({ accountType: 'microsoft' });
    const account = await service.loginWithDeviceCode();
    expect(account.name).toBe('TestPlayer');

    // 1. 刚登录：直接复用 mc-access-1
    let resolved = await service.resolveLaunchAuth();
    expect(resolved.label).toBe('正版账号 TestPlayer');
    expect(resolved.auth).toMatchObject({
      playerName: 'TestPlayer',
      uuid: '11111111-2222-3333-4444-555555555555',
      accessToken: 'mc-access-1',
      userType: 'msa',
      xuid: '2535000000000001',
    });
    expect(state.counts.refresh).toBe(0);

    // 2. 超过 24h 有效期前 30 分钟：自动刷新
    nowRef.value += 86400 * 1000 - 10 * 60 * 1000;
    resolved = await service.resolveLaunchAuth();
    expect(state.counts.refresh).toBe(1);
    expect(resolved.auth.accessToken).toBe('mc-access-2');
    // 刷新令牌已轮换并加密保存
    const file = JSON.parse(await fsp.readFile(path.join(tmpRoot, 'accounts.json'), 'utf8'));
    expect(file.accounts[0].refreshToken).toBe('plain:ms-refresh-2');
    expect(file.accounts[0].minecraftAccessToken).toBe('plain:mc-access-2');
    expect(file.accounts[0].xuid).toBe('2535000000000001');

    // 3. 刷新后的令牌在有效期内不再重复刷新
    nowRef.value += 60 * 1000;
    resolved = await service.resolveLaunchAuth();
    expect(state.counts.refresh).toBe(1);
    expect(resolved.auth.accessToken).toBe('mc-access-2');
  });

  it('刷新令牌被撤销时提示重新登录', async () => {
    state.tokenMode = 'ok';
    const { service, nowRef } = makeService({ accountType: 'microsoft' });
    await service.loginWithDeviceCode();
    // 篡改存储的 refresh token 以模拟被撤销
    const accountsPath = path.join(tmpRoot, 'accounts.json');
    const file = JSON.parse(await fsp.readFile(accountsPath, 'utf8'));
    file.accounts[0].refreshToken = 'plain:revoked';
    file.accounts[0].minecraftAccessTokenExpiresAt = new Date(Date.parse('2020-01-01T00:00:00Z')).toISOString();
    await fsp.writeFile(accountsPath, JSON.stringify(file), 'utf8');
    nowRef.value += 1000;
    await expect(service.resolveLaunchAuth()).rejects.toMatchObject({ code: 'MSA_RELOGIN_REQUIRED' });
    try {
      await service.resolveLaunchAuth();
    } catch (error) {
      expect((error as LauncherError).suggestion).toContain('重新');
    }
  });

  it('离线模式下使用离线账号与离线 UUID，不访问网络', async () => {
    const { service } = makeService({ accountType: 'offline', offlineName: 'Steve' });
    const resolved = await service.resolveLaunchAuth();
    expect(resolved.label).toBe('离线账号 Steve');
    expect(resolved.auth).toMatchObject({ playerName: 'Steve', uuid: offlineUuid('Steve'), accessToken: '0', userType: 'legacy' });
    expect(state.counts.token).toBe(0);
    expect(state.counts.refresh).toBe(0);
  });

  it('Microsoft 模式下没有登录账号时给出可读错误', async () => {
    const { service } = makeService({ accountType: 'microsoft' });
    await expect(service.resolveLaunchAuth()).rejects.toMatchObject({ code: 'NO_MSA_ACCOUNT' });
  });

  it('多账号：切换活跃账号、移除账号后自动回退', async () => {
    state.tokenMode = 'ok';
    const { service } = makeService({ accountType: 'microsoft' });
    const first = await service.loginWithDeviceCode();
    // 第二个账号：通过修改 mock 档案模拟（直接操作 store 更简单，但这里通过 store 写入第二个账号）
    const store = new AccountStore(tmpRoot);
    const file = await store.load();
    file.accounts.push({
      id: '22222222-2222-2222-2222-222222222222',
      uuid: '22222222-2222-2222-2222-222222222222',
      name: 'SecondPlayer',
      refreshToken: 'plain:ms-refresh-x',
      minecraftAccessToken: 'plain:mc-access-x',
      minecraftAccessTokenExpiresAt: new Date(Date.now() + 86400_000).toISOString(),
      addedAt: new Date().toISOString(),
      lastLoginAt: new Date().toISOString(),
    });
    await store.save(file);

    let list = await service.setActiveAccount('22222222-2222-2222-2222-222222222222');
    expect(list.activeAccountId).toBe('22222222-2222-2222-2222-222222222222');
    expect(list.accounts.map((a) => a.name).sort()).toEqual(['SecondPlayer', 'TestPlayer']);
    const resolved = await service.resolveLaunchAuth();
    expect(resolved.auth.playerName).toBe('SecondPlayer');

    list = await service.removeAccount('22222222-2222-2222-2222-222222222222');
    expect(list.activeAccountId).toBe(first.id);
    expect(list.accounts).toHaveLength(1);
    await expect(service.setActiveAccount('does-not-exist')).rejects.toMatchObject({ code: 'ACCOUNT_NOT_FOUND' });
  });

  it('账号文件损坏时报 ACCOUNTS_INVALID；错误前缀的密文无法解密', async () => {
    await fsp.writeFile(path.join(tmpRoot, 'accounts.json'), '{ broken', 'utf8');
    const store = new AccountStore(tmpRoot);
    await expect(store.load()).rejects.toMatchObject({ code: 'ACCOUNTS_INVALID' });
    const cipher = plainCipher();
    expect(cipher.decrypt('dpapi:abcdef')).toBeNull();
    expect(cipher.decrypt(cipher.encrypt('secret'))).toBe('secret');
  });
});

describe('启动命令脱敏与 UUID 工具', () => {
  it('redactCommand / describeCommandForLog 隐藏访问令牌', () => {
    const command = ['java', '-cp', 'a;b', 'Main', '--username', 'Steve', '--accessToken', 'super-secret-token', '--uuid', 'u'];
    const redacted = redactCommand(command);
    expect(redacted).toContain('***');
    expect(redacted.join(' ')).not.toContain('super-secret-token');
    expect(redacted[command.indexOf('--username') + 1]).toBe('Steve');
    const text = describeCommandForLog(command);
    expect(text).not.toContain('super-secret-token');
    expect(text).toContain('--accessToken ***');
    // 原始数组不被修改
    expect(command[command.indexOf('--accessToken') + 1]).toBe('super-secret-token');
  });

  it('formatUuid 支持 32 位无连字符输入', () => {
    expect(formatUuid('11111111222233334444555555555555')).toBe('11111111-2222-3333-4444-555555555555');
    expect(formatUuid('11111111-2222-3333-4444-555555555555')).toBe('11111111-2222-3333-4444-555555555555');
  });
});
