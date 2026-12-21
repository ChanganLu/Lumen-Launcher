import fsp from 'node:fs/promises';
import path from 'node:path';
import { LauncherError } from '../errors';
import { atomicWriteJson } from '../library/resourceLibrary';

export interface SecretCipher {
  readonly kind: string;
  encrypt(plain: string): string;
  decrypt(cipher: string): string | null;
}

/**
 * 默认的“明文 + 前缀”实现：令牌保存在数据目录的 accounts.json 中（文件权限尽量收紧为 0600）。
 * 可替换为系统密钥库/DPAPI 等实现；替换后旧的 plain: 凭据将无法解密，需要重新登录。
 */
export function plainCipher(): SecretCipher {
  return {
    kind: 'plain',
    encrypt: (plain) => `plain:${plain}`,
    decrypt: (cipher) => (typeof cipher === 'string' && cipher.startsWith('plain:') ? cipher.slice(6) : null),
  };
}

export interface StoredMicrosoftAccount {
  id: string;
  uuid: string;
  name: string;
  xuid?: string;
  /** 以下令牌字段均为密文（由 SecretCipher 加密） */
  refreshToken: string;
  minecraftAccessToken?: string;
  minecraftAccessTokenExpiresAt?: string;
  skinUrl?: string;
  addedAt: string;
  lastLoginAt: string;
  lastRefreshedAt?: string;
}

export interface AccountsFile {
  formatVersion: 1;
  activeAccountId: string | null;
  accounts: StoredMicrosoftAccount[];
}

export interface PublicAccount {
  id: string;
  uuid: string;
  name: string;
  xuid?: string;
  skinUrl?: string;
  addedAt: string;
  lastLoginAt: string;
  lastRefreshedAt?: string;
  minecraftTokenExpiresAt?: string;
  hasRefreshToken: boolean;
}

export function toPublicAccount(stored: StoredMicrosoftAccount): PublicAccount {
  const pub: PublicAccount = {
    id: stored.id,
    uuid: stored.uuid,
    name: stored.name,
    addedAt: stored.addedAt,
    lastLoginAt: stored.lastLoginAt,
    hasRefreshToken: Boolean(stored.refreshToken),
  };
  if (stored.xuid) pub.xuid = stored.xuid;
  if (stored.skinUrl) pub.skinUrl = stored.skinUrl;
  if (stored.lastRefreshedAt) pub.lastRefreshedAt = stored.lastRefreshedAt;
  if (stored.minecraftAccessTokenExpiresAt) pub.minecraftTokenExpiresAt = stored.minecraftAccessTokenExpiresAt;
  return pub;
}

function emptyFile(): AccountsFile {
  return { formatVersion: 1, activeAccountId: null, accounts: [] };
}

/** 微软正版账号存储：<dataDir>/accounts.json（只保存密文令牌，不保存微软账号/密码/手机号） */
export class AccountStore {
  constructor(
    private readonly dataDir: string,
    readonly cipher: SecretCipher = plainCipher(),
  ) {}

  get filePath(): string {
    return path.join(this.dataDir, 'accounts.json');
  }

  async load(): Promise<AccountsFile> {
    let text: string;
    try {
      text = await fsp.readFile(this.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyFile();
      throw new LauncherError(`无法读取账号数据：${this.filePath}`, {
        code: 'ACCOUNTS_READ_FAILED',
        suggestion: '请检查数据目录的读写权限。',
        cause: error,
      });
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new LauncherError(`账号数据文件不是有效的 JSON：${this.filePath}`, {
        code: 'ACCOUNTS_INVALID',
        suggestion: '请修复或删除 accounts.json（删除后需要重新登录 Microsoft 账号）。',
        cause: error,
      });
    }
    const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<AccountsFile>;
    const accounts = Array.isArray(input.accounts)
      ? input.accounts.filter(
          (item): item is StoredMicrosoftAccount =>
            Boolean(item) && typeof item.uuid === 'string' && typeof item.id === 'string' && typeof item.name === 'string',
        )
      : [];
    const activeAccountId =
      typeof input.activeAccountId === 'string' && accounts.some((a) => a.id === input.activeAccountId) ? input.activeAccountId : null;
    return { formatVersion: 1, activeAccountId, accounts };
  }

  async save(file: AccountsFile): Promise<void> {
    await fsp.mkdir(this.dataDir, { recursive: true });
    await atomicWriteJson(this.filePath, {
      formatVersion: 1,
      activeAccountId: file.activeAccountId,
      accounts: file.accounts,
    } satisfies AccountsFile);
    // 尽量收紧文件权限（Windows 上为尽力而为）
    await fsp.chmod(this.filePath, 0o600).catch(() => undefined);
  }
}

export function decryptOrNull(cipher: SecretCipher, value: string | undefined | null): string | null {
  if (!value) return null;
  try {
    return cipher.decrypt(value);
  } catch {
    return null;
  }
}
