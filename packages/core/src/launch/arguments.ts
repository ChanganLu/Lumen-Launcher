import path from 'node:path';
import { evaluateRules, type RuleEnvironment } from '../mojang/rules';
import type { RuledArgument, VersionJson } from '../mojang/versionJson';
import type { PlatformInfo } from '../platform';
import type { Profile, ProfileLock } from '../profile/schema';

export interface AuthInfo {
  playerName: string;
  uuid: string;
  accessToken: string;
  userType: string;
  xuid?: string;
  clientId?: string;
}

export interface LaunchCommandInput {
  profile: Profile;
  lock: ProfileLock;
  versionJson: VersionJson;
  env: RuleEnvironment;
  platform: PlatformInfo;
  instanceRoot: string;
  librariesDir: string;
  assetsDir: string;
  nativesDir: string;
  classpath: string[];
  mainClass: string;
  auth: AuthInfo;
  minMemoryMb: number;
  maxMemoryMb: number;
  extraJvmArgs: string[];
  extraGameArgs?: string[];
  launcherName: string;
  launcherVersion: string;
  logConfigPath?: string;
  logConfigArgument?: string;
}

export interface BuiltCommand {
  jvmArgs: string[];
  gameArgs: string[];
  mainClass: string;
  unknownPlaceholders: string[];
}

export function createFeatures(profile: Profile): Record<string, boolean> {
  return {
    is_demo_user: false,
    has_custom_resolution: Boolean(profile.resolution),
    has_quick_plays_support: false,
    is_quick_play_singleplayer: false,
    is_quick_play_multiplayer: false,
    is_quick_play_realms: false,
  };
}

const PLACEHOLDER_RE = /\$\{([A-Za-z0-9_]+)\}/g;

export function substituteVariables(text: string, vars: Record<string, string | undefined>, unknown?: Set<string>): string {
  return text.replace(PLACEHOLDER_RE, (match, name: string) => {
    const value = vars[name];
    if (value === undefined) {
      unknown?.add(name);
      return match;
    }
    return value;
  });
}

/** 展开 arguments 列表：按 rules 过滤条件参数并拍平字符串数组 */
export function flattenArguments(list: (string | RuledArgument)[] | undefined, env: RuleEnvironment): string[] {
  const out: string[] = [];
  for (const item of list ?? []) {
    if (typeof item === 'string') {
      out.push(item);
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    if (item.rules && !evaluateRules(item.rules, env)) continue;
    const values = Array.isArray(item.value) ? item.value : [item.value];
    for (const value of values) {
      if (typeof value === 'string') out.push(value);
    }
  }
  return out;
}

export function buildLaunchVariables(input: LaunchCommandInput): Record<string, string> {
  const { profile, lock, versionJson, platform, auth } = input;
  const vars: Record<string, string> = {
    auth_player_name: auth.playerName,
    auth_uuid: auth.uuid,
    auth_access_token: auth.accessToken,
    auth_session: auth.accessToken,
    auth_xuid: auth.xuid ?? '',
    clientid: auth.clientId ?? '',
    user_type: auth.userType,
    user_properties: '{}',
    version_name: lock.loader.effectiveVersionId,
    version_type: versionJson.type ?? 'release',
    game_directory: input.instanceRoot,
    assets_root: input.assetsDir,
    game_assets: input.assetsDir,
    assets_index_name: lock.minecraft.assetIndex.id,
    natives_directory: input.nativesDir,
    library_directory: input.librariesDir,
    classpath: input.classpath.join(platform.pathSeparator),
    classpath_separator: platform.pathSeparator,
    launcher_name: input.launcherName,
    launcher_version: input.launcherVersion,
    primary_jar: input.classpath[input.classpath.length - 1] ?? '',
  };
  if (profile.resolution) {
    vars.resolution_width = String(profile.resolution.width);
    vars.resolution_height = String(profile.resolution.height);
  }
  return vars;
}

export function buildJvmArguments(input: LaunchCommandInput, vars: Record<string, string>, unknown: Set<string>): string[] {
  const json = input.versionJson;
  const args: string[] = [`-Xms${input.minMemoryMb}m`, `-Xmx${input.maxMemoryMb}m`];

  const rawJvm = flattenArguments(json.arguments?.jvm, input.env);
  if (rawJvm.length > 0) {
    for (const arg of rawJvm) args.push(substituteVariables(arg, vars, unknown));
  } else {
    // 极旧版本没有 arguments.jvm：使用最小可用的默认参数
    args.push(
      `-Djava.library.path=${input.nativesDir}`,
      '-cp',
      input.classpath.join(input.platform.pathSeparator),
    );
  }

  // 日志配置
  if (input.logConfigPath) {
    if (input.logConfigArgument) {
      args.push(substituteVariables(input.logConfigArgument.replace('${path}', input.logConfigPath), vars, unknown));
    } else {
      args.push(`-Dlog4j.configurationFile=${input.logConfigPath}`);
    }
  }
  for (const extra of input.extraJvmArgs) args.push(extra);
  return args;
}

export function buildGameArguments(input: LaunchCommandInput, vars: Record<string, string>, unknown: Set<string>): string[] {
  const json = input.versionJson;
  const raw: string[] = [];
  if (json.arguments?.game && json.arguments.game.length > 0) {
    raw.push(...flattenArguments(json.arguments.game, input.env));
  } else if (json.minecraftArguments) {
    raw.push(...json.minecraftArguments.split(/\s+/).filter(Boolean));
  }
  const args = raw.map((arg) => substituteVariables(arg, vars, unknown));
  for (const extra of input.extraGameArgs ?? []) args.push(extra);
  return args;
}

export function buildLaunchCommand(input: LaunchCommandInput): BuiltCommand {
  const vars = buildLaunchVariables(input);
  const unknown = new Set<string>();
  const jvmArgs = buildJvmArguments(input, vars, unknown);
  const gameArgs = buildGameArguments(input, vars, unknown);
  const built: BuiltCommand = { jvmArgs, gameArgs, mainClass: input.mainClass, unknownPlaceholders: [...unknown] };
  if (input.profile.resolution) {
    // 某些版本 JSON 未声明 has_custom_resolution 特性时，确保分辨率参数生效
    const hasWidth = gameArgs.includes('--width') || gameArgs.some((a) => a.startsWith('--width='));
    if (!hasWidth) gameArgs.push('--width', String(input.profile.resolution.width), '--height', String(input.profile.resolution.height));
  }
  return built;
}

export function fullCommandLine(javaPath: string, built: BuiltCommand): string[] {
  return [javaPath, ...built.jvmArgs, built.mainClass, ...built.gameArgs];
}

const SENSITIVE_ARG_FLAGS = new Set(['--accessToken', '--session', '--authAccessToken']);

/** 把命令行中的访问令牌等敏感值替换为 ***，用于日志与界面展示 */
export function redactCommand(command: string[]): string[] {
  const out = [...command];
  for (let i = 0; i < out.length - 1; i++) {
    if (SENSITIVE_ARG_FLAGS.has(out[i]!)) out[i + 1] = '***';
  }
  return out;
}

export function describeCommandForLog(command: string[]): string {
  return redactCommand(command)
    .map((part) => (/[\s"]/.test(part) ? JSON.stringify(part) : part))
    .join(' ');
}

export function resolveInstanceAssetsDir(instanceRoot: string): string {
  return path.join(instanceRoot, 'assets');
}
