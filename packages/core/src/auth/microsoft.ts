import { LauncherError } from '../errors';
import { silentLogger, type Logger } from '../logger';
import type { HttpClient, RawHttpResponse } from '../net/http';

export const MSA_AUTHORITY = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
/** 设备码授权使用的权限范围：Xbox Live 登录 + 离线刷新令牌 */
export const MSA_SCOPE = 'XboxLive.signin offline_access';

export interface DeviceCodeInfo {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  intervalSeconds: number;
  expiresInSeconds: number;
  message?: string;
}

export interface MsTokenSet {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
  scope?: string;
  tokenType?: string;
}

interface DeviceCodeResponse {
  device_code?: string;
  user_code?: string;
  verification_uri?: string;
  expires_in?: number;
  interval?: number;
  message?: string;
  error?: string;
  error_description?: string;
  error_codes?: number[];
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
  error_codes?: number[];
}

/** 轮询设备码时表示用户尚未完成授权（继续等待） */
export class DeviceAuthPendingError extends Error {
  constructor() {
    super('authorization_pending');
    this.name = 'DeviceAuthPendingError';
  }
}

/** 轮询过快，需要增加轮询间隔 */
export class DeviceAuthSlowDownError extends Error {
  constructor() {
    super('slow_down');
    this.name = 'DeviceAuthSlowDownError';
  }
}

function describeOAuthError(prefix: string, response: RawHttpResponse<{ error?: string; error_description?: string; error_codes?: number[] }>): string {
  const data = response.data;
  const oauthError = data?.error ?? '';
  const description = data?.error_description ?? response.text?.slice(0, 300) ?? '';
  const codes = data?.error_codes?.join(', ') ?? '';
  const clientIdInvalid =
    oauthError === 'invalid_client' ||
    /AADSTS700016|AADSTS7000218|AADSTS700038|AADSTS9002325|not found in the directory|not a valid application identifier|unauthorized_client/i.test(description) ||
    codes.includes('700016') ||
    codes.includes('7000218');
  if (clientIdInvalid) {
    return 'Microsoft 应用 Client ID 无效或未启用公共客户端';
  }
  if (oauthError === 'invalid_grant') return 'Microsoft 登录凭据已过期或已被撤销';
  const tail = description ? `：${description.split('.')[0]?.slice(0, 160) ?? ''}` : '';
  return `${prefix}（HTTP ${response.status}${tail}）`;
}

function oauthErrorCode(response: RawHttpResponse<{ error?: string; error_description?: string; error_codes?: number[] }>): string {
  const description = response.data?.error_description ?? '';
  if (response.data?.error === 'invalid_client' || /AADSTS700016|AADSTS7000218|AADSTS700038|not a valid application identifier|unauthorized_client/i.test(description)) {
    return 'MSA_CLIENT_ID_INVALID';
  }
  return 'MSA_OAUTH_FAILED';
}

function toTokenSet(data: TokenResponse): MsTokenSet {
  return {
    accessToken: data.access_token ?? '',
    refreshToken: data.refresh_token ?? '',
    expiresInSeconds: typeof data.expires_in === 'number' ? data.expires_in : 3600,
    scope: data.scope,
    tokenType: data.token_type,
  };
}

/**
 * Microsoft OAuth 2.0 设备码流程（公共客户端，无需 client secret）：
 * 用户在浏览器中输入设备码并登录，启动器永远看不到密码。
 */
export class MicrosoftOAuthClient {
  private readonly logger: Logger;

  constructor(
    private readonly http: HttpClient,
    logger?: Logger,
  ) {
    this.logger = logger ?? silentLogger;
  }

  async requestDeviceCode(clientId: string, options?: { signal?: AbortSignal }): Promise<DeviceCodeInfo> {
    if (!clientId) {
      throw new LauncherError('尚未配置 Microsoft 应用 Client ID', {
        code: 'MSA_CLIENT_ID_MISSING',
        suggestion: '请在“设置 → 账号”中填写你在 Azure 注册的应用（客户端）ID（Personal Microsoft accounts + 允许公共客户端流），或设置环境变量 LUMEN_MS_CLIENT_ID。',
      });
    }
    const response = await this.http.requestRaw<DeviceCodeResponse>(
      'POST',
      `${MSA_AUTHORITY}/devicecode`,
      { kind: 'form', value: { client_id: clientId, scope: MSA_SCOPE } },
      { signal: options?.signal },
    );
    if (!response.ok || !response.data?.device_code || !response.data.user_code) {
      this.logger.warn(`[auth] devicecode 失败：HTTP ${response.status} ${response.text.slice(0, 300)}`);
      const message = describeOAuthError('获取 Microsoft 设备码失败', response);
      throw new LauncherError(message, {
        code: oauthErrorCode(response),
        suggestion:
          oauthErrorCode(response) === 'MSA_CLIENT_ID_INVALID'
            ? '请确认 Client ID 抄写无误（Azure 门户 → 应用注册 → 应用程序(客户端) ID），并在“身份验证”中启用“允许公共客户端流”。'
            : '请检查网络连接后重试。',
      });
    }
    this.logger.info(`[auth] 已获取设备码：verification_uri=${response.data.verification_uri ?? ''}，interval=${response.data.interval ?? '?'}s，expires_in=${response.data.expires_in ?? '?'}s`);
    const info: DeviceCodeInfo = {
      deviceCode: response.data.device_code,
      userCode: response.data.user_code,
      verificationUri: response.data.verification_uri ?? 'https://www.microsoft.com/link',
      intervalSeconds: typeof response.data.interval === 'number' && response.data.interval > 0 ? response.data.interval : 5,
      expiresInSeconds: typeof response.data.expires_in === 'number' ? response.data.expires_in : 900,
      message: response.data.message,
    };
    return info;
  }

  /**
   * 轮询设备码令牌端点一次。用户尚未完成时抛出 DeviceAuthPendingError / DeviceAuthSlowDownError。
   */
  async pollDeviceToken(clientId: string, deviceCode: string, options?: { signal?: AbortSignal }): Promise<MsTokenSet> {
    const response = await this.http.requestRaw<TokenResponse>(
      'POST',
      `${MSA_AUTHORITY}/token`,
      {
        kind: 'form',
        value: {
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          client_id: clientId,
          device_code: deviceCode,
        },
      },
      { signal: options?.signal },
    );
    if (response.ok && response.data?.access_token) {
      const tokens = toTokenSet(response.data);
      if (!tokens.refreshToken) {
        throw new LauncherError('Microsoft 未返回离线刷新令牌（refresh_token）', {
          code: 'MSA_NO_REFRESH_TOKEN',
          suggestion: '请确认应用配置允许公共客户端流并请求了 offline_access 范围后重试。',
        });
      }
      return tokens;
    }
    const error = response.data?.error;
    if (error === 'authorization_pending') throw new DeviceAuthPendingError();
    if (error === 'slow_down') throw new DeviceAuthSlowDownError();
    this.logger.warn(`[auth] token 轮询失败：HTTP ${response.status} error=${error ?? '?'} ${(response.data?.error_description ?? '').slice(0, 300)}`);
    if (error === 'expired_token' || error === 'bad_verification_code') {
      throw new LauncherError('设备码已过期或无效', {
        code: 'MSA_CODE_EXPIRED',
        suggestion: '请重新发起 Microsoft 登录以获取新的设备码。',
      });
    }
    if (error === 'authorization_declined' || error === 'access_denied') {
      throw new LauncherError('已取消 Microsoft 登录授权', {
        code: 'MSA_DECLINED',
        suggestion: '如需登录，请重新发起并在浏览器中同意授权。',
      });
    }
    throw new LauncherError(describeOAuthError('Microsoft 登录失败', response), {
      code: oauthErrorCode(response),
      suggestion: '请稍后重试；若问题持续出现，请在 Azure 门户检查应用配置。',
    });
  }

  async refresh(clientId: string, refreshToken: string, options?: { signal?: AbortSignal }): Promise<MsTokenSet> {
    const response = await this.http.requestRaw<TokenResponse>(
      'POST',
      `${MSA_AUTHORITY}/token`,
      {
        kind: 'form',
        value: {
          grant_type: 'refresh_token',
          client_id: clientId,
          refresh_token: refreshToken,
          scope: MSA_SCOPE,
        },
      },
      { signal: options?.signal },
    );
    if (response.ok && response.data?.access_token) {
      const tokens = toTokenSet(response.data);
      // 刷新响应可能不返回新的 refresh_token（沿用旧的）
      if (!tokens.refreshToken) tokens.refreshToken = refreshToken;
      return tokens;
    }
    this.logger.warn(`[auth] refresh 失败：HTTP ${response.status} error=${response.data?.error ?? '?'} ${(response.data?.error_description ?? '').slice(0, 300)}`);
    const error = response.data?.error;
    const description = response.data?.error_description ?? '';
    if (error === 'invalid_grant' || /AADSTS70000|AADSTS70008|AADSTS50173|AADSTS7000215|has expired|revoked/i.test(description)) {
      throw new LauncherError('Microsoft 登录凭据已过期或已被撤销', {
        code: 'MSA_RELOGIN_REQUIRED',
        suggestion: '请在账号页面重新点击“使用 Microsoft 登录”完成授权。',
      });
    }
    throw new LauncherError(describeOAuthError('刷新 Microsoft 登录凭据失败', response), {
      code: oauthErrorCode(response),
      suggestion: '请在账号页面重新登录 Microsoft 账号。',
    });
  }
}
