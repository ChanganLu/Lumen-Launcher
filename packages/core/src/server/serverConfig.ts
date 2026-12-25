import { LauncherError } from '../errors';
import { parseServerProperty } from './ports';

export type ServerDifficulty = 'peaceful' | 'easy' | 'normal' | 'hard';
export type ServerGamemode = 'survival' | 'creative' | 'adventure' | 'spectator';

export interface ServerPropertiesConfig {
  port: number;
  motd: string;
  onlineMode: boolean;
  maxPlayers: number;
  viewDistance: number;
  simulationDistance: number;
  difficulty: ServerDifficulty;
  gamemode: ServerGamemode;
  pvp: boolean;
  whiteList: boolean;
  enforceWhitelist: boolean;
  allowFlight: boolean;
  enableCommandBlock: boolean;
  spawnProtection: number;
  /** 主世界文件夹名（level-name）；只读展示，不通过配置补丁修改以免误换世界目录 */
  levelName: string;
}

export type EditableServerProperties = Omit<ServerPropertiesConfig, 'levelName'>;

export interface ServerPropertiesPatch {
  port?: number;
  motd?: string;
  onlineMode?: boolean;
  maxPlayers?: number;
  viewDistance?: number;
  simulationDistance?: number;
  difficulty?: ServerDifficulty;
  gamemode?: ServerGamemode;
  pvp?: boolean;
  whiteList?: boolean;
  enforceWhitelist?: boolean;
  allowFlight?: boolean;
  enableCommandBlock?: boolean;
  spawnProtection?: number;
}

export interface ServerJavaConfig {
  minMemoryMb?: number;
  maxMemoryMb?: number;
}

export interface ServerJavaEffective {
  minMemoryMb: number;
  maxMemoryMb: number;
}

export interface ServerConfigView {
  properties: ServerPropertiesConfig;
  java: ServerJavaEffective;
}

export interface ServerConfigPatch {
  properties?: ServerPropertiesPatch;
  java?: ServerJavaConfig;
}

export const DEFAULT_SERVER_JAVA_MIN_MB = 512;

export function defaultServerMaxMemoryMb(javaMajor?: number): number {
  return (javaMajor ?? 21) >= 25 ? 4096 : 2048;
}

const DIFFICULTIES: ServerDifficulty[] = ['peaceful', 'easy', 'normal', 'hard'];
const GAMEMODES: ServerGamemode[] = ['survival', 'creative', 'adventure', 'spectator'];

function parseBool(value: string, fallback: boolean): boolean {
  const v = value.trim().toLowerCase();
  if (v === 'true' || v === '1' || v === 'yes' || v === 'on') return true;
  if (v === 'false' || v === '0' || v === 'no' || v === 'off') return false;
  return fallback;
}

function parseIntInRange(value: string, fallback: number, min: number, max: number): number {
  if (!/^-?\d+$/.test(value.trim())) return fallback;
  const n = Number(value.trim());
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

function invalidServerConfig(message: string, suggestion: string): LauncherError {
  return new LauncherError(message, { code: 'SERVER_CONFIG_INVALID', suggestion });
}

function requireIntInRange(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw invalidServerConfig(`${label}无效：${String(value)}`, `${label}必须是 ${min}–${max} 之间的整数。`);
  }
  return value;
}

function requireBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') {
    throw invalidServerConfig(`${label}无效：${String(value)}`, `${label}必须是开启（true）或关闭（false）。`);
  }
  return value;
}

function requireEnum<T extends string>(value: unknown, label: string, allowed: readonly T[]): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw invalidServerConfig(`${label}无效：${String(value)}`, `${label}只能是：${allowed.join(' / ')}。`);
  }
  return value as T;
}

/** 从 server.properties 文本解析常用配置（缺失/非法时回退到模板默认值） */
export function parseServerPropertiesConfig(text: string | null | undefined): ServerPropertiesConfig {
  const get = (key: string, fallback: string) => parseServerProperty(text, key, fallback);
  const difficultyRaw = get('difficulty', 'easy').toLowerCase();
  const gamemodeRaw = get('gamemode', 'survival').toLowerCase();
  return {
    port: parseIntInRange(get('server-port', '25565'), 25565, 1, 65535),
    motd: get('motd', 'A Minecraft Server') || 'A Minecraft Server',
    onlineMode: parseBool(get('online-mode', 'true'), true),
    maxPlayers: parseIntInRange(get('max-players', '20'), 20, 1, 2000),
    viewDistance: parseIntInRange(get('view-distance', '10'), 10, 3, 32),
    simulationDistance: parseIntInRange(get('simulation-distance', '10'), 10, 3, 32),
    difficulty: DIFFICULTIES.includes(difficultyRaw as ServerDifficulty) ? (difficultyRaw as ServerDifficulty) : 'easy',
    gamemode: GAMEMODES.includes(gamemodeRaw as ServerGamemode) ? (gamemodeRaw as ServerGamemode) : 'survival',
    pvp: parseBool(get('pvp', 'true'), true),
    whiteList: parseBool(get('white-list', 'false'), false),
    enforceWhitelist: parseBool(get('enforce-whitelist', 'false'), false),
    allowFlight: parseBool(get('allow-flight', 'false'), false),
    enableCommandBlock: parseBool(get('enable-command-block', 'false'), false),
    spawnProtection: parseIntInRange(get('spawn-protection', '16'), 16, 0, 1000),
    levelName: get('level-name', 'world') || 'world',
  };
}

/** 把 server.properties 中的某个键设置为新值（存在则替换首行，不存在则追加） */
export function setServerProperty(content: string, key: string, value: string): string {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`^\\s*${escaped}\\s*=.*$`, 'm');
  if (pattern.test(content)) return content.replace(pattern, `${key}=${value}`);
  const suffix = content.endsWith('\n') ? '' : '\n';
  return `${content}${suffix}${key}=${value}\n`;
}

/** 根据配置补丁生成新的 server.properties 内容（先完整校验，再返回结果；不写文件） */
export function applyServerPropertiesPatch(content: string, patch: ServerPropertiesPatch | undefined): string {
  if (!patch) return content;
  const updates: { key: string; value: string }[] = [];
  const p = patch;
  if (p.port !== undefined) {
    updates.push({ key: 'server-port', value: String(requireIntInRange(p.port, '端口', 1, 65535)) });
  }
  if (p.motd !== undefined) {
    if (typeof p.motd !== 'string') throw invalidServerConfig('MOTD 无效', 'MOTD 必须是文本。');
    const motd = p.motd.trim();
    if (!motd || motd.length > 200 || /[\r\n]/.test(motd)) {
      throw invalidServerConfig('MOTD 无效', 'MOTD 不能为空、不能包含换行，且长度不能超过 200 个字符。');
    }
    updates.push({ key: 'motd', value: motd });
  }
  if (p.onlineMode !== undefined) updates.push({ key: 'online-mode', value: String(requireBoolean(p.onlineMode, '正版验证（online-mode）')) });
  if (p.maxPlayers !== undefined) updates.push({ key: 'max-players', value: String(requireIntInRange(p.maxPlayers, '最大人数', 1, 2000)) });
  if (p.viewDistance !== undefined) updates.push({ key: 'view-distance', value: String(requireIntInRange(p.viewDistance, '显示距离（view-distance）', 3, 32)) });
  if (p.simulationDistance !== undefined) {
    updates.push({ key: 'simulation-distance', value: String(requireIntInRange(p.simulationDistance, '模拟距离（simulation-distance）', 3, 32)) });
  }
  if (p.difficulty !== undefined) updates.push({ key: 'difficulty', value: requireEnum(p.difficulty, '难度', DIFFICULTIES) });
  if (p.gamemode !== undefined) updates.push({ key: 'gamemode', value: requireEnum(p.gamemode, '默认游戏模式', GAMEMODES) });
  if (p.pvp !== undefined) updates.push({ key: 'pvp', value: String(requireBoolean(p.pvp, 'PvP')) });
  if (p.whiteList !== undefined) updates.push({ key: 'white-list', value: String(requireBoolean(p.whiteList, '白名单（white-list）')) });
  if (p.enforceWhitelist !== undefined) {
    updates.push({ key: 'enforce-whitelist', value: String(requireBoolean(p.enforceWhitelist, '强制白名单（enforce-whitelist）')) });
  }
  if (p.allowFlight !== undefined) updates.push({ key: 'allow-flight', value: String(requireBoolean(p.allowFlight, '允许飞行（allow-flight）')) });
  if (p.enableCommandBlock !== undefined) {
    updates.push({ key: 'enable-command-block', value: String(requireBoolean(p.enableCommandBlock, '允许命令方块')) });
  }
  if (p.spawnProtection !== undefined) {
    updates.push({ key: 'spawn-protection', value: String(requireIntInRange(p.spawnProtection, '出生点保护', 0, 1000)) });
  }
  let next = content;
  for (const { key, value } of updates) next = setServerProperty(next, key, value);
  return next;
}

/** 计算服务端实例的有效 Java 内存配置（未设置时使用默认值） */
export function effectiveServerJavaConfig(java: ServerJavaConfig | undefined, javaMajor?: number): ServerJavaEffective {
  const maxDefault = defaultServerMaxMemoryMb(javaMajor);
  const maxMemoryMb =
    typeof java?.maxMemoryMb === 'number' && Number.isFinite(java.maxMemoryMb) && java.maxMemoryMb >= 256
      ? Math.round(java.maxMemoryMb)
      : maxDefault;
  const minRaw =
    typeof java?.minMemoryMb === 'number' && Number.isFinite(java.minMemoryMb) && java.minMemoryMb >= 128
      ? Math.round(java.minMemoryMb)
      : Math.min(DEFAULT_SERVER_JAVA_MIN_MB, maxMemoryMb);
  return { minMemoryMb: Math.min(minRaw, maxMemoryMb), maxMemoryMb };
}

/** 校验并合并 Java 内存配置补丁 */
export function applyServerJavaPatch(current: ServerJavaEffective, patch: ServerJavaConfig | undefined): ServerJavaEffective {
  if (!patch) return { ...current };
  const min = patch.minMemoryMb !== undefined ? requireIntInRange(patch.minMemoryMb, '最小内存（MB）', 128, 131072) : current.minMemoryMb;
  const max = patch.maxMemoryMb !== undefined ? requireIntInRange(patch.maxMemoryMb, '最大内存（MB）', 256, 262144) : current.maxMemoryMb;
  if (min > max) {
    throw invalidServerConfig(`最小内存（${min} MB）不能大于最大内存（${max} MB）`, '请调整最小/最大内存，使最小内存不超过最大内存。');
  }
  return { minMemoryMb: min, maxMemoryMb: max };
}
