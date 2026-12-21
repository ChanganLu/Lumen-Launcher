import type { LauncherConfig } from '../config/config';
import { errorMessage, LauncherError } from '../errors';
import type { AuthInfo } from '../launch/arguments';
import { silentLogger, type Logger } from '../logger';
import { sleep as defaultSleep, type HttpClient } from '../net/http';
import {
  AccountStore,
  decryptOrNull,
  toPublicAccount,
  type AccountsFile,
  type PublicAccount,
  type StoredMicrosoftAccount,
} from './accountStore';
import { MinecraftAuthChain, type MinecraftSession } from './minecraftAuth';
import { normalizeUuid, offlineUuid } from './offline';
import {
  DeviceAuthPendingError,
  DeviceAuthSlowDownError,
  MicrosoftOAuthClient,
  type DeviceCodeInfo,
  type MsTokenSet,
} from './microsoft';

export interface AuthServiceOptions {
  dataDir: string;
  http: HttpClient;
  config: () => LauncherConfig;
  logger?: Logger;
  sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
}

export interface DeviceLoginOptions {
  signal?: AbortSignal;
  onDeviceCode?: (info: DeviceCodeInfo) => void;
  onStatus?: (message: string) => void;
  /** 可选：校验登录结果必须匹配的期望账号 */
  expected?: { name?: string; uuid?: string };
}

export interface AccountListResult {
  accounts: PublicAccount[];
  activeAccountId: string | null;
}

export interface LaunchAuthResult {
  auth: AuthInfo;
  label: string;
  account?: PublicAccount;
}

const TOKEN_REFRESH_MARGIN_MS = 30 * 60 * 1000;

function msaCancelled(): LauncherError {
  return new LauncherError('已取消 Microsoft 登录', {
    code: 'MSA_CANCELLED',
    suggestion: '可重新点击“使用 Microsoft 登录”。',
  });
}

/**
 * 账号服务：Microsoft OAuth 设备码登录、Xbox→Minecraft 令牌链、令牌保存与刷新、启动时的账号解析。
 */
export class AuthService {
  readonly store: AccountStore;
  private readonly http: HttpClient;
  private readonly config: () => LauncherConfig;
  private readonly logger: Logger;
  private readonly oauth: MicrosoftOAuthClient;
  private readonly chain: MinecraftAuthChain;
  private readonly sleepImpl: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly now: () => number;

  constructor(options: AuthServiceOptions) {
    this.http = options.http;
    this.config = options.config;
    this.logger = options.logger ?? silentLogger;
    this.store = new AccountStore(options.dataDir);
    this.oauth = new MicrosoftOAuthClient(this.http, this.logger);
    this.chain = new MinecraftAuthChain(this.http, this.logger);
    this.sleepImpl = options.sleepImpl ?? defaultSleep;
    this.now = options.now ?? (() => Date.now());
  }

  /** 配置的 Microsoft 应用 Client ID（也支持环境变量 LUMEN_MS_CLIENT_ID） */
  getClientId(): string {
    const fromConfig = this.config().auth.msClientId?.trim();
    const fromEnv = process.env.LUMEN_MS_CLIENT_ID?.trim();
    return fromEnv || fromConfig || '';
  }

  requireClientId(): string {
    const clientId = this.getClientId();
    if (!clientId) {
      throw new LauncherError('尚未配置 Microsoft 应用 Client ID', {
        code: 'MSA_CLIENT_ID_MISSING',
        suggestion:
          '第三方启动器必须使用自己注册的 Azure 应用：请按 docs/MSA_LOGIN.md 免费注册一个应用（约 2 分钟），然后在“设置 → 账号”中粘贴“应用程序(客户端) ID”，或设置环境变量 LUMEN_MS_CLIENT_ID。',
      });
    }
    return clientId;
  }

  async listAccounts(): Promise<AccountListResult> {
    const file = await this.store.load();
    return { accounts: file.accounts.map(toPublicAccount), activeAccountId: file.activeAccountId };
  }

  /** 第 1 步：向 Microsoft 申请设备码（返回 user_code 与验证网址，供界面/终端展示） */
  async startDeviceCode(options?: { signal?: AbortSignal }): Promise<DeviceCodeInfo> {
    const clientId = this.requireClientId();
    if (options?.signal?.aborted) throw msaCancelled();
    return this.oauth.requestDeviceCode(clientId, options);
  }

  /**
   * 第 2 步：使用已获取的设备码轮询直到用户在浏览器完成授权，然后走完
   * Xbox Live → XSTS → Minecraft 令牌链并保存账号。
   */
  async completeDeviceLogin(info: DeviceCodeInfo, options: DeviceLoginOptions = {}): Promise<PublicAccount> {
    const clientId = this.requireClientId();
    const signal = options.signal;
    options.onStatus?.('正在等待在浏览器中完成 Microsoft 登录…');
    this.logger.info(`[auth] 开始轮询设备码登录结果（interval=${info.intervalSeconds}s，有效期=${info.expiresInSeconds}s）`);
    let pendingCount = 0;
    let intervalSeconds = Math.max(1, info.intervalSeconds || 5);
    const deadline = this.now() + (info.expiresInSeconds || 900) * 1000;
    let tokens: MsTokenSet | null = null;

    const wait = async (ms: number): Promise<void> => {
      try {
        await this.sleepImpl(ms, signal);
      } catch (error) {
        if (signal?.aborted) throw msaCancelled();
        throw error;
      }
      if (signal?.aborted) throw msaCancelled();
    };

    for (;;) {
      if (signal?.aborted) throw msaCancelled();
      if (this.now() > deadline) {
        throw new LauncherError('设备码已过期', {
          code: 'MSA_CODE_EXPIRED',
          suggestion: '请重新发起 Microsoft 登录以获取新的设备码。',
        });
      }
      try {
        tokens = await this.oauth.pollDeviceToken(clientId, info.deviceCode, { signal });
        break;
      } catch (error) {
        if (error instanceof DeviceAuthPendingError) {
          pendingCount++;
          if (pendingCount === 1 || pendingCount % 12 === 0) {
            this.logger.info(`[auth] 等待用户在浏览器完成授权…（已轮询 ${pendingCount} 次）`);
          }
          await wait(intervalSeconds * 1000);
          continue;
        }
        if (error instanceof DeviceAuthSlowDownError) {
          intervalSeconds += 5;
          this.logger.info(`[auth] 服务端要求降低轮询频率，间隔调整为 ${intervalSeconds}s`);
          await wait(intervalSeconds * 1000);
          continue;
        }
        if (signal?.aborted || (error instanceof LauncherError && error.code === 'CANCELLED')) throw msaCancelled();
        throw error;
      }
    }

    this.logger.info(`[auth] 已取得 Microsoft 令牌（scope=${tokens.scope ?? '未知'}），开始换取 Xbox Live / Minecraft 令牌`);
    options.onStatus?.('正在完成 Xbox Live → XSTS → Minecraft 身份验证…');
    let session: MinecraftSession;
    try {
      session = await this.chain.exchangeCode(tokens.accessToken, { signal });
    } catch (error) {
      if (error instanceof LauncherError) {
        this.logger.warn(`[auth] 令牌链失败（${error.code}）：${error.message}${error.suggestion ? `；建议：${error.suggestion}` : ''}`);
        throw error;
      }
      this.logger.warn(`[auth] 令牌链异常：${errorMessage(error)}`);
      throw new LauncherError(`完成 Minecraft 身份验证失败：${errorMessage(error)}`, {
        code: 'MC_AUTH_FAILED',
        suggestion: '请稍后重试。',
        cause: error,
      });
    }

    const expected = options.expected;
    if (expected?.uuid && normalizeUuid(session.profile.uuid) !== normalizeUuid(expected.uuid)) {
      throw new LauncherError(`登录的账号 UUID（${session.profile.uuid}）与期望的 ${expected.uuid} 不一致`, {
        code: 'MSA_ACCOUNT_MISMATCH',
        suggestion: '请确认在浏览器中使用的是正确的 Microsoft 账户，或移除期望账号校验后重试。',
      });
    }
    if (expected?.name && session.profile.name.toLowerCase() !== expected.name.toLowerCase()) {
      throw new LauncherError(`登录的玩家名（${session.profile.name}）与期望的 ${expected.name} 不一致`, {
        code: 'MSA_ACCOUNT_MISMATCH',
        suggestion: '请确认在浏览器中使用的是正确的 Microsoft 账户，或移除期望账号校验后重试。',
      });
    }

    const account = await this.upsertFromSession(tokens, session);
    this.logger.info(`已登录 Microsoft 账号：${account.name}（${account.uuid}）`);
    return account;
  }

  /** 一步完成设备码登录（供 CLI 与测试使用） */
  async loginWithDeviceCode(options: DeviceLoginOptions = {}): Promise<PublicAccount> {
    const info = await this.startDeviceCode({ signal: options.signal });
    options.onDeviceCode?.(info);
    return this.completeDeviceLogin(info, options);
  }

  private async upsertFromSession(tokens: MsTokenSet, session: MinecraftSession, options?: { preserveAddedAt?: boolean }): Promise<PublicAccount> {
    const cipher = this.store.cipher;
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const file = await this.store.load();
    const existing = file.accounts.find((a) => a.uuid.toLowerCase() === session.profile.uuid.toLowerCase());
    const stored: StoredMicrosoftAccount = {
      id: existing?.id ?? session.profile.uuid,
      uuid: session.profile.uuid,
      name: session.profile.name,
      refreshToken: cipher.encrypt(tokens.refreshToken),
      minecraftAccessToken: cipher.encrypt(session.accessToken),
      minecraftAccessTokenExpiresAt: new Date(nowMs + session.expiresInSeconds * 1000).toISOString(),
      addedAt: existing?.addedAt ?? nowIso,
      lastLoginAt: options?.preserveAddedAt && existing ? existing.lastLoginAt : nowIso,
      lastRefreshedAt: nowIso,
    };
    const xuid = session.xuid ?? existing?.xuid;
    if (xuid) stored.xuid = xuid;
    const skinUrl = session.profile.skinUrl ?? existing?.skinUrl;
    if (skinUrl) stored.skinUrl = skinUrl;
    file.accounts = [stored, ...file.accounts.filter((a) => a.id !== stored.id)];
    file.activeAccountId = stored.id;
    await this.store.save(file);
    return toPublicAccount(stored);
  }

  private async findStored(id: string): Promise<{ file: AccountsFile; stored: StoredMicrosoftAccount }> {
    const file = await this.store.load();
    const stored = file.accounts.find((a) => a.id === id);
    if (!stored) {
      throw new LauncherError('找不到该 Microsoft 账号', {
        code: 'ACCOUNT_NOT_FOUND',
        suggestion: '请刷新账号列表，必要时重新登录 Microsoft 账号。',
      });
    }
    return { file, stored };
  }

  /** 使用保存的 refresh token 刷新 Minecraft 访问令牌（并顺带更新玩家名/皮肤） */
  async refreshAccount(id: string, options?: { signal?: AbortSignal }): Promise<PublicAccount> {
    const clientId = this.requireClientId();
    const { stored } = await this.findStored(id);
    const refreshToken = decryptOrNull(this.store.cipher, stored.refreshToken);
    if (!refreshToken) {
      throw new LauncherError('无法解密已保存的 Microsoft 登录凭据', {
        code: 'MSA_RELOGIN_REQUIRED',
        suggestion: '请在账号页面重新点击“使用 Microsoft 登录”完成授权。',
      });
    }
    const tokens = await this.oauth.refresh(clientId, refreshToken, { signal: options?.signal });
    const session = await this.chain.exchangeCode(tokens.accessToken, { signal: options?.signal });
    const account = await this.upsertFromSession(tokens, session, { preserveAddedAt: true });
    // 刷新后保持原来的活跃账号不变（upsertFromSession 会设为活跃，这里无需恢复）
    return account;
  }

  async setActiveAccount(id: string | null): Promise<AccountListResult> {
    const file = await this.store.load();
    if (id !== null && !file.accounts.some((a) => a.id === id)) {
      throw new LauncherError('要切换的 Microsoft 账号不存在', {
        code: 'ACCOUNT_NOT_FOUND',
        suggestion: '请刷新账号列表。',
      });
    }
    file.activeAccountId = id;
    await this.store.save(file);
    return { accounts: file.accounts.map(toPublicAccount), activeAccountId: id };
  }

  async removeAccount(id: string): Promise<AccountListResult> {
    const file = await this.store.load();
    file.accounts = file.accounts.filter((a) => a.id !== id);
    if (file.activeAccountId === id) {
      file.activeAccountId = file.accounts[0]?.id ?? null;
    }
    await this.store.save(file);
    return { accounts: file.accounts.map(toPublicAccount), activeAccountId: file.activeAccountId };
  }

  private launchAuthFromStored(stored: StoredMicrosoftAccount, accessToken: string): LaunchAuthResult {
    const account = toPublicAccount(stored);
    return {
      account,
      label: `正版账号 ${stored.name}`,
      auth: {
        playerName: stored.name,
        uuid: stored.uuid,
        accessToken,
        userType: 'msa',
        xuid: stored.xuid ?? '',
        clientId: '',
      },
    };
  }

  /**
   * 启动时解析账号：
   * - 离线模式：使用 config.account.username（离线 UUID）；
   * - Microsoft 模式：使用 activeAccountId 对应的正版账号；令牌临近过期时自动用 refresh token 续期。
   */
  async resolveLaunchAuth(): Promise<LaunchAuthResult> {
    const config = this.config();
    if (config.account.type !== 'microsoft') {
      const username = config.account.username?.trim() || 'Player';
      const uuid = offlineUuid(username);
      return {
        label: `离线账号 ${username}`,
        auth: { playerName: username, uuid, accessToken: '0', userType: 'legacy', xuid: '', clientId: '' },
      };
    }

    const file = await this.store.load();
    const id = file.activeAccountId;
    if (!id) {
      throw new LauncherError('尚未登录 Microsoft 账号', {
        code: 'NO_MSA_ACCOUNT',
        suggestion: '请在“账号”页面点击“使用 Microsoft 登录”完成正版账号登录，或在“账号”页面切换回离线账号。',
      });
    }
    const stored = file.accounts.find((a) => a.id === id);
    if (!stored) {
      throw new LauncherError('当前选中的 Microsoft 账号不存在', {
        code: 'NO_MSA_ACCOUNT',
        suggestion: '请在“账号”页面重新选择或登录 Microsoft 账号。',
      });
    }
    const accessToken = decryptOrNull(this.store.cipher, stored.minecraftAccessToken);
    const expiresAt = stored.minecraftAccessTokenExpiresAt ? Date.parse(stored.minecraftAccessTokenExpiresAt) : 0;
    if (accessToken && expiresAt - this.now() > TOKEN_REFRESH_MARGIN_MS) {
      return this.launchAuthFromStored(stored, accessToken);
    }
    // 需要续期
    this.logger.info('Minecraft 访问令牌临近过期，正在刷新…');
    await this.refreshAccount(id);
    const updated = await this.findStored(id);
    const refreshedToken = decryptOrNull(this.store.cipher, updated.stored.minecraftAccessToken);
    if (!refreshedToken) {
      throw new LauncherError('刷新后的 Minecraft 访问令牌不可用', {
        code: 'MSA_RELOGIN_REQUIRED',
        suggestion: '请在账号页面重新登录 Microsoft 账号。',
      });
    }
    return this.launchAuthFromStored(updated.stored, refreshedToken);
  }

  /** 用于界面/CLI 展示当前账号状态 */
  async describeActiveAccount(): Promise<{ mode: 'offline' | 'microsoft'; label: string; account?: PublicAccount }> {
    const config = this.config();
    if (config.account.type !== 'microsoft') {
      return { mode: 'offline', label: `离线账号 ${config.account.username}` };
    }
    const list = await this.listAccounts();
    const active = list.accounts.find((a) => a.id === list.activeAccountId);
    return { mode: 'microsoft', label: active ? `正版账号 ${active.name}` : '未登录 Microsoft 账号', account: active };
  }
}

