import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { LauncherError } from '../errors';
import { DEFAULT_MIRROR, MIRRORS, type MirrorId } from '../net/mirror';

/**
 * 各平台的默认真实数据目录（Windows: %APPDATA%\LumenLauncher\data；
 * macOS: ~/Library/Application Support/LumenLauncher/data；Linux: $XDG_DATA_HOME/lumen-launcher）。
 * 可用环境变量 LUMEN_DATA_DIR 覆盖。
 */
export function defaultDataDir(): string {
  const fromEnv = process.env.LUMEN_DATA_DIR;
  if (fromEnv && fromEnv.trim()) return path.resolve(fromEnv.trim());
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'LumenLauncher', 'data');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'LumenLauncher', 'data');
  }
  const xdg = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(xdg, 'lumen-launcher');
}

export type SharedStorageMethod = 'hardlink' | 'symlink';
export type AccountType = 'offline' | 'microsoft';
export type ThemeMode = 'dark' | 'light' | 'system';
export type AccentColor = 'emerald' | 'blue' | 'violet' | 'amber' | 'rose';
export type UiLanguage = 'en' | 'zh';

export const THEME_MODES: { id: ThemeMode; label: string }[] = [
  { id: 'dark', label: '深色' },
  { id: 'light', label: '浅色' },
  { id: 'system', label: '跟随系统' },
];

export const ACCENT_COLORS: { id: AccentColor; label: string }[] = [
  { id: 'emerald', label: '翡翠绿' },
  { id: 'blue', label: '星蓝' },
  { id: 'violet', label: '紫罗兰' },
  { id: 'amber', label: '琥珀' },
  { id: 'rose', label: '玫红' },
];

export interface LauncherConfig {
  formatVersion: 1;
  /** 桌面端界面语言：默认英文（en），可切换为中文（zh） */
  language: UiLanguage;
  /** 下载源：官方源或 BMCLAPI；默认值见 DEFAULT_MIRROR */
  mirror: MirrorId;
  /** 实验性开关：共享只读对象存储，默认关闭 */
  experimentalSharedStorage: boolean;
  /** 共享方式：硬链接（默认）或符号链接 */
  sharedStorageMethod: SharedStorageMethod;
  /** CurseForge API Key（x-api-key），留空表示未配置 */
  curseForgeApiKey: string;
  java: {
    /** 全局 Java 可执行文件路径覆盖 */
    path: string | null;
    /** 缺少兼容 Java 时自动下载 Mojang 运行时 */
    autoDownloadRuntime: boolean;
    defaultMinMemoryMb: number;
    defaultMaxMemoryMb: number;
  };
  account: {
    /** 启动时使用的账号类型：离线账号或 Microsoft 正版账号（后者使用 accounts.json 中的活跃账号） */
    type: AccountType;
    username: string;
  };
  auth: {
    /** 自建 Azure 应用（公共客户端）的 Application (client) ID；设备码登录必需 */
    msClientId: string;
  };
  /** 资源库根目录覆盖（留空/null 表示使用 <数据目录>/library） */
  libraryDir: string | null;
  appearance: {
    theme: ThemeMode;
    accent: AccentColor;
  };
  download: {
    concurrency: number;
    retriesPerUrl: number;
    retryDelayMs: number;
  };
  manifestCacheMinutes: number;
}

export const DEFAULT_CONFIG: LauncherConfig = {
  formatVersion: 1,
  language: 'en',
  mirror: DEFAULT_MIRROR,
  experimentalSharedStorage: false,
  sharedStorageMethod: 'hardlink',
  curseForgeApiKey: '',
  java: {
    path: null,
    autoDownloadRuntime: true,
    defaultMinMemoryMb: 512,
    defaultMaxMemoryMb: 2048,
  },
  account: {
    type: 'offline',
    username: 'Player',
  },
  auth: {
    msClientId: '',
  },
  libraryDir: null,
  appearance: {
    theme: 'dark',
    accent: 'emerald',
  },
  download: {
    concurrency: 12,
    retriesPerUrl: 2,
    retryDelayMs: 800,
  },
  manifestCacheMinutes: 30,
};

export function configFilePath(dataDir: string): string {
  return path.join(dataDir, 'config.json');
}

function asString(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** 合并默认值并校正非法字段，返回规范化后的配置 */
export function sanitizeConfig(raw: unknown): LauncherConfig {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const java = (input.java && typeof input.java === 'object' ? input.java : {}) as Record<string, unknown>;
  const account = (input.account && typeof input.account === 'object' ? input.account : {}) as Record<string, unknown>;
  const auth = (input.auth && typeof input.auth === 'object' ? input.auth : {}) as Record<string, unknown>;
  const appearance = (input.appearance && typeof input.appearance === 'object' ? input.appearance : {}) as Record<string, unknown>;
  const download = (input.download && typeof input.download === 'object' ? input.download : {}) as Record<string, unknown>;
  const mirror = input.mirror === 'bmclapi' || input.mirror === 'official' ? input.mirror : DEFAULT_MIRROR;
  const method = input.sharedStorageMethod === 'symlink' ? 'symlink' : 'hardlink';
  const accountType: AccountType = account.type === 'microsoft' ? 'microsoft' : 'offline';
  const theme: ThemeMode = appearance.theme === 'light' || appearance.theme === 'system' ? appearance.theme : 'dark';
  const accent: AccentColor = ACCENT_COLORS.some((c) => c.id === appearance.accent) ? (appearance.accent as AccentColor) : 'emerald';
  const language: UiLanguage = input.language === 'zh' ? 'zh' : 'en';
  return {
    formatVersion: 1,
    language,
    mirror,
    experimentalSharedStorage: asBoolean(input.experimentalSharedStorage, false),
    sharedStorageMethod: method,
    curseForgeApiKey: asString(input.curseForgeApiKey, '').trim(),
    java: {
      path: typeof java.path === 'string' && java.path.trim() ? java.path.trim() : null,
      autoDownloadRuntime: asBoolean(java.autoDownloadRuntime, true),
      defaultMinMemoryMb: asNumber(java.defaultMinMemoryMb, DEFAULT_CONFIG.java.defaultMinMemoryMb, 128, 65536),
      defaultMaxMemoryMb: asNumber(java.defaultMaxMemoryMb, DEFAULT_CONFIG.java.defaultMaxMemoryMb, 256, 262144),
    },
    account: {
      type: accountType,
      username: asString(account.username, DEFAULT_CONFIG.account.username).trim() || 'Player',
    },
    auth: {
      msClientId: asString(auth.msClientId, '').trim(),
    },
    libraryDir: typeof input.libraryDir === 'string' && input.libraryDir.trim() ? input.libraryDir.trim() : null,
    appearance: {
      theme,
      accent,
    },
    download: {
      concurrency: asNumber(download.concurrency, DEFAULT_CONFIG.download.concurrency, 1, 64),
      retriesPerUrl: asNumber(download.retriesPerUrl, DEFAULT_CONFIG.download.retriesPerUrl, 0, 10),
      retryDelayMs: asNumber(download.retryDelayMs, DEFAULT_CONFIG.download.retryDelayMs, 0, 60_000),
    },
    manifestCacheMinutes: asNumber(input.manifestCacheMinutes, DEFAULT_CONFIG.manifestCacheMinutes, 0, 24 * 60),
  };
}

export async function loadConfig(dataDir: string): Promise<LauncherConfig> {
  const file = configFilePath(dataDir);
  let text: string;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      const config = sanitizeConfig({});
      await saveConfig(dataDir, config);
      return config;
    }
    throw new LauncherError(`无法读取配置文件：${file}`, {
      code: 'CONFIG_READ_FAILED',
      suggestion: '请检查数据目录的读写权限，或删除损坏的 config.json 后重启。',
      cause: error,
    });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new LauncherError(`配置文件不是有效的 JSON：${file}`, {
      code: 'CONFIG_INVALID',
      suggestion: '请修复或删除 config.json（删除后会恢复默认配置）。',
      cause: error,
    });
  }
  return sanitizeConfig(raw);
}

export async function saveConfig(dataDir: string, config: LauncherConfig): Promise<void> {
  const file = configFilePath(dataDir);
  await fsp.mkdir(dataDir, { recursive: true });
  // 临时文件名带随机后缀：并发保存时互不干扰
  const temp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  await fsp.writeFile(temp, `${JSON.stringify(sanitizeConfig(config), null, 2)}\n`, 'utf8');
  try {
    await fsp.rename(temp, file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST' || code === 'EPERM' || code === 'EACCES') {
      await fsp.rm(file, { force: true });
      await fsp.rename(temp, file);
    } else {
      await fsp.rm(temp, { force: true }).catch(() => undefined);
      throw error;
    }
  }
}

export interface ConfigPatch {
  language?: UiLanguage;
  mirror?: MirrorId;
  experimentalSharedStorage?: boolean;
  sharedStorageMethod?: SharedStorageMethod;
  curseForgeApiKey?: string;
  java?: Partial<LauncherConfig['java']>;
  account?: Partial<LauncherConfig['account']>;
  auth?: Partial<LauncherConfig['auth']>;
  libraryDir?: string | null;
  appearance?: Partial<LauncherConfig['appearance']>;
  download?: Partial<LauncherConfig['download']>;
  manifestCacheMinutes?: number;
}

export function applyConfigPatch(current: LauncherConfig, patch: ConfigPatch): LauncherConfig {
  return sanitizeConfig({
    ...current,
    ...patch,
    java: { ...current.java, ...patch.java },
    account: { ...current.account, ...patch.account },
    auth: { ...current.auth, ...patch.auth },
    appearance: { ...current.appearance, ...patch.appearance },
    download: { ...current.download, ...patch.download },
  });
}

export function describeMirror(mirror: MirrorId): string {
  return MIRRORS[mirror]?.label ?? mirror;
}
