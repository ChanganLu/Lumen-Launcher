import { LauncherError } from '../errors';
import { silentLogger, type Logger } from '../logger';
import type { HttpClient } from '../net/http';

export const XBOX_USER_AUTH_URL = 'https://user.auth.xboxlive.com/user/authenticate';
export const XSTS_AUTHORIZE_URL = 'https://xsts.auth.xboxlive.com/xsts/authorize';
export const MC_LOGIN_WITH_XBOX_URL = 'https://api.minecraftservices.com/authentication/login_with_xbox';
export const MC_ENTITLEMENTS_URL = 'https://api.minecraftservices.com/entitlements/mcstore';
export const MC_PROFILE_URL = 'https://api.minecraftservices.com/minecraft/profile';

export interface XboxDisplayClaim {
  uhs?: string;
  xid?: string;
}

export interface XboxAuthResult {
  xblToken: string;
  xstsToken: string;
  uhs: string;
  xuid?: string;
}

export interface MinecraftSkin {
  id?: string;
  state?: string;
  url: string;
  variant?: string;
}

export interface MinecraftProfile {
  /** 32 位无连字符小写 */
  id: string;
  /** 带连字符的小写 UUID */
  uuid: string;
  name: string;
  skins: MinecraftSkin[];
  skinUrl?: string;
}

export interface MinecraftSession {
  accessToken: string;
  expiresInSeconds: number;
  profile: MinecraftProfile;
  xuid?: string;
}

export function formatUuid(id32: string): string {
  const clean = id32.replace(/-/g, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(clean)) return id32.toLowerCase();
  return `${clean.slice(0, 8)}-${clean.slice(8, 12)}-${clean.slice(12, 16)}-${clean.slice(16, 20)}-${clean.slice(20)}`;
}

/** XSTS XErr 错误码 → 人类可读说明与建议 */
export function describeXstsError(xerr: number): { message: string; suggestion: string } {
  switch (xerr) {
    case 2148916233:
      return {
        message: '该 Microsoft 账户尚未创建 Xbox 档案',
        suggestion: '请先用该账户登录一次 https://www.xbox.com 或 Xbox 应用完成 Xbox 档案创建，然后重试。',
      };
    case 2148916235:
      return {
        message: '该账户所在地区不支持 Xbox Live',
        suggestion: '请检查 Microsoft 账户的地区设置（account.microsoft.com/profile）后重试。',
      };
    case 2148916236:
    case 2148916237:
      return {
        message: '该账户需要通过成人验证（韩国地区要求）',
        suggestion: '请先在 Xbox 官网完成成人身份验证后重试。',
      };
    case 2148916238:
      return {
        message: '这是未成年账户，需要加入 Microsoft 家庭组',
        suggestion: '请让家长/监护人通过 https://account.microsoft.com/family 将该账户加入家庭组后重试。',
      };
    case 2148916227:
      return { message: '该 Xbox 账户已被封禁', suggestion: '请查看 Xbox 账户的封禁状态（enforcement.xbox.com）。' };
    case 2148916229:
      return { message: '该 Xbox 账户存在异常，暂时无法登录', suggestion: '请稍后重试或联系 Xbox 支持。' };
    case 2148916243:
    case 2148916244:
      return { message: '该账户需要完成额外的验证', suggestion: '请打开 https://www.xbox.com 登录该账户并按提示完成验证后重试。' };
    default:
      return {
        message: `Xbox 授权失败（XErr ${xerr}）`,
        suggestion: '请确认该 Microsoft 账户可以正常登录 Xbox（https://www.xbox.com），然后重试。',
      };
  }
}

interface XboxAuthResponse {
  Token?: string;
  DisplayClaims?: { xui?: XboxDisplayClaim[] };
  XErr?: number;
  Message?: string;
  Redirect?: string;
}

interface McLoginResponse {
  access_token?: string;
  expires_in?: number;
  username?: string;
  token_type?: string;
  errorMessage?: string;
  error?: string;
}

interface McProfileResponse {
  id?: string;
  name?: string;
  skins?: MinecraftSkin[];
  errorMessage?: string;
}

/**
 * Xbox Live → XSTS → Minecraft Services 令牌链。
 */
export class MinecraftAuthChain {
  private readonly logger: Logger;

  constructor(
    private readonly http: HttpClient,
    logger?: Logger,
  ) {
    this.logger = logger ?? silentLogger;
  }

  async authenticateXbox(msAccessToken: string, options?: { signal?: AbortSignal }): Promise<{ xblToken: string; uhs: string; xuid?: string }> {
    const response = await this.http.requestRaw<XboxAuthResponse>(
      'POST',
      XBOX_USER_AUTH_URL,
      {
        kind: 'json',
        value: {
          Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: `d=${msAccessToken}` },
          RelyingParty: 'http://auth.xboxlive.com',
          TokenType: 'JWT',
        },
      },
      { headers: { 'x-xbl-contract-version': '1', Accept: 'application/json' }, signal: options?.signal },
    );
    const claim = response.data?.DisplayClaims?.xui?.[0];
    if (!response.ok || !response.data?.Token || !claim?.uhs) {
      this.logger.warn(`[auth] XBL user/authenticate 失败：HTTP ${response.status} body=${response.text.slice(0, 300)}`);
      throw new LauncherError(`Xbox Live 身份验证失败（HTTP ${response.status}）`, {
        code: 'XBL_AUTH_FAILED',
        suggestion: '请稍后重试；若持续失败，请尝试在账号页面重新登录 Microsoft 账号。',
      });
    }
    this.logger.info(`[auth] Xbox Live 身份验证成功（uhs=${claim.uhs}${claim.xid ? `，xid=${claim.xid}` : ''}）`);
    const result: { xblToken: string; uhs: string; xuid?: string } = { xblToken: response.data.Token, uhs: claim.uhs };
    if (claim.xid) result.xuid = claim.xid;
    return result;
  }

  async authorizeXsts(xblToken: string, options?: { signal?: AbortSignal }): Promise<{ xstsToken: string; uhs: string; xuid?: string }> {
    const response = await this.http.requestRaw<XboxAuthResponse>(
      'POST',
      XSTS_AUTHORIZE_URL,
      {
        kind: 'json',
        value: {
          Properties: { SandboxId: 'RETAIL', UserTokens: [xblToken] },
          RelyingParty: 'rp://api.minecraftservices.com/',
          TokenType: 'JWT',
        },
      },
      { headers: { 'x-xbl-contract-version': '1', Accept: 'application/json' }, signal: options?.signal },
    );
    const claim = response.data?.DisplayClaims?.xui?.[0];
    if (!response.ok || !response.data?.Token || !claim?.uhs) {
      this.logger.warn(`[auth] XSTS authorize 失败：HTTP ${response.status} body=${response.text.slice(0, 300)}`);
      const xerr = Number(response.data?.XErr);
      if (Number.isFinite(xerr) && xerr > 0) {
        const described = describeXstsError(xerr);
        throw new LauncherError(described.message, {
          code: `XSTS_XERR_${xerr}`,
          suggestion: described.suggestion,
          details: { xerr },
        });
      }
      throw new LauncherError(`XSTS 授权失败（HTTP ${response.status}）`, {
        code: 'XSTS_AUTH_FAILED',
        suggestion: '请稍后重试；若持续失败，请尝试在账号页面重新登录 Microsoft 账号。',
      });
    }
    this.logger.info(`[auth] XSTS 授权成功（uhs=${claim.uhs}）`);
    const result: { xstsToken: string; uhs: string; xuid?: string } = { xstsToken: response.data.Token, uhs: claim.uhs };
    if (claim.xid) result.xuid = claim.xid;
    return result;
  }

  async loginWithXbox(uhs: string, xstsToken: string, options?: { signal?: AbortSignal }): Promise<{ accessToken: string; expiresInSeconds: number }> {
    const response = await this.http.requestRaw<McLoginResponse>(
      'POST',
      MC_LOGIN_WITH_XBOX_URL,
      { kind: 'json', value: { identityToken: `XBL3.0 x=${uhs};${xstsToken}` } },
      { headers: { Accept: 'application/json' }, signal: options?.signal },
    );
    if (!response.ok || !response.data?.access_token) {
      this.logger.warn(`[auth] login_with_xbox 失败：HTTP ${response.status} body=${response.text.slice(0, 300)}`);
      const detail = response.data?.errorMessage ?? response.data?.error ?? '';
      // Mojang 对可调用 Minecraft 登录接口的 Entra 应用 Client ID 实行白名单：新注册的应用默认会收到 403 Invalid app registration
      if (response.status === 403 && /invalid app registration/i.test(detail || response.text)) {
        throw new LauncherError('Minecraft 服务拒绝了当前 Microsoft 应用 Client ID（HTTP 403：Invalid app registration）', {
          code: 'MC_APP_NOT_ALLOWLISTED',
          suggestion:
            '微软登录与 Xbox/XSTS 授权都已成功，但调用 Minecraft 登录接口的 Client ID 需要被 Mojang 加入白名单，新注册的 Azure 应用默认不在名单内（与 Entra 配置无关）。请打开 https://aka.ms/AppRegInfo 按说明提交应用审批表单（步骤见 docs/MSA_LOGIN.md 的“HTTP 403 Invalid app registration”一节），获批后用同一个 Client ID 重试；审批不保证通过且需要等待，期间可继续使用离线账号。',
          details: { status: 403 },
        });
      }
      throw new LauncherError(`换取 Minecraft 访问令牌失败（HTTP ${response.status}${detail ? `：${detail}` : ''}）`, {
        code: 'MC_LOGIN_FAILED',
        suggestion: '请稍后重试；如果问题持续出现，请确认该 Microsoft 账户拥有 Minecraft Java 版，并查看 docs/MSA_LOGIN.md 的常见错误表。',
      });
    }
    this.logger.info(`[auth] Minecraft 访问令牌获取成功（expires_in=${response.data.expires_in ?? '?'}s）`);
    return {
      accessToken: response.data.access_token,
      expiresInSeconds: typeof response.data.expires_in === 'number' ? response.data.expires_in : 86400,
    };
  }

  /** 检查账户是否拥有 Minecraft Java 版（entitlements/mcstore） */
  async checkEntitlements(mcAccessToken: string, options?: { signal?: AbortSignal }): Promise<string[]> {
    const response = await this.http.getRaw<{ items?: { name?: string }[] }>(MC_ENTITLEMENTS_URL, {
      headers: { Authorization: `Bearer ${mcAccessToken}`, Accept: 'application/json' },
      signal: options?.signal,
    });
    if (response.status === 401) {
      this.logger.warn('[auth] entitlements/mcstore 返回 401（Minecraft 访问令牌无效）');
      throw new LauncherError('Minecraft 访问令牌无效（HTTP 401）', {
        code: 'MC_TOKEN_INVALID',
        suggestion: '请在账号页面刷新或重新登录 Microsoft 账号。',
      });
    }
    if (!response.ok) {
      this.logger.warn(`[auth] entitlements/mcstore 返回 HTTP ${response.status}：${response.text.slice(0, 200)}`);
      return [];
    }
    const names = (response.data?.items ?? []).map((item) => item.name ?? '').filter(Boolean);
    this.logger.info(`[auth] entitlements/mcstore 成功：${names.join(', ') || '（无条目）'}`);
    return names;
  }

  /** 获取游戏档案；404 表示账户没有购买游戏或尚未创建档案 */
  async fetchProfile(mcAccessToken: string, options?: { signal?: AbortSignal }): Promise<MinecraftProfile | null> {
    const response = await this.http.getRaw<McProfileResponse>(MC_PROFILE_URL, {
      headers: { Authorization: `Bearer ${mcAccessToken}`, Accept: 'application/json' },
      signal: options?.signal,
    });
    if (response.status === 404) {
      this.logger.warn('[auth] minecraft/profile 返回 404（账户未创建档案或未拥有游戏）');
      return null;
    }
    if (response.status === 401) {
      this.logger.warn('[auth] minecraft/profile 返回 401（Minecraft 访问令牌无效）');
      throw new LauncherError('Minecraft 访问令牌无效（HTTP 401）', {
        code: 'MC_TOKEN_INVALID',
        suggestion: '请在账号页面刷新或重新登录 Microsoft 账号。',
      });
    }
    if (!response.ok || !response.data?.id || !response.data.name) {
      this.logger.warn(`[auth] minecraft/profile 失败：HTTP ${response.status} body=${response.text.slice(0, 200)}`);
      throw new LauncherError(`获取 Minecraft 游戏档案失败（HTTP ${response.status}）`, {
        code: 'MC_PROFILE_FAILED',
        suggestion: '请稍后重试。',
      });
    }
    const skins: MinecraftSkin[] = Array.isArray(response.data.skins)
      ? response.data.skins.filter((s): s is MinecraftSkin => Boolean(s && typeof s.url === 'string'))
      : [];
    const activeSkin = skins.find((s) => s.state === 'ACTIVE') ?? skins[0];
    const profile: MinecraftProfile = {
      id: response.data.id.replace(/-/g, '').toLowerCase(),
      uuid: formatUuid(response.data.id),
      name: response.data.name,
      skins,
    };
    if (activeSkin?.url) profile.skinUrl = activeSkin.url;
    this.logger.info(`[auth] 获取 Minecraft 档案成功：${profile.name}（${profile.uuid}）`);
    return profile;
  }

  /**
   * 完整链路：MSA access token → Xbox Live → XSTS → Minecraft access token → 所有权/档案校验。
   */
  async exchangeCode(msAccessToken: string, options?: { signal?: AbortSignal }): Promise<MinecraftSession> {
    const xbl = await this.authenticateXbox(msAccessToken, options);
    const xsts = await this.authorizeXsts(xbl.xblToken, options);
    const uhs = xsts.uhs || xbl.uhs;
    const mc = await this.loginWithXbox(uhs, xsts.xstsToken, options);
    // 所有权检查（此请求也会刷新服务端状态）；随后拉取档案
    const items = await this.checkEntitlements(mc.accessToken, options);
    const profile = await this.fetchProfile(mc.accessToken, options);
    if (!profile) {
      throw new LauncherError('该 Microsoft 账户未拥有 Minecraft Java 版，或尚未创建游戏档案', {
        code: 'MSA_NOT_OWNED',
        suggestion: '请确认登录的是已购买 Minecraft Java 版的 Microsoft 账户，并在 https://www.minecraft.net 创建过档案后重试。',
        details: { entitlements: items },
      });
    }
    if (items.length === 0) {
      // 部分账户该接口可能返回空列表但档案存在；档案存在即视为可玩，仅记录
    }
    const session: MinecraftSession = {
      accessToken: mc.accessToken,
      expiresInSeconds: mc.expiresInSeconds,
      profile,
    };
    const xuid = xsts.xuid ?? xbl.xuid;
    if (xuid) session.xuid = xuid;
    return session;
  }
}
