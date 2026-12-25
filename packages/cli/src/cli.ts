import nodePath from 'node:path';
import {
  DEFAULT_CONFIG,
  LauncherContext,
  LauncherError,
  createConsoleLogger,
  defaultDataDir,
  describeCommandForLog,
  detectPlatform,
  errorMessage,
  loaderDisplayName,
  modSideLabel,
  toUserFacingError,
  type AccentColor,
  type ImportKind,
  type JobProgress,
  type LauncherConfig,
  type LoaderType,
  type MirrorId,
  type Profile,
  type Requirement,
  type ServerType,
  type ThemeMode,
} from '@lumen/core';

const VERSION = '1.0.0';

const HELP = `Lumen Launcher CLI ${VERSION}

用法: lumen [全局选项] <命令> [参数]

全局选项:
  --data-dir <目录>        指定数据目录（默认: %APPDATA%\\LumenLauncher\\data 或 $LUMEN_DATA_DIR）
  --mirror <official|bmclapi>  本次运行临时覆盖下载源（不写入配置文件）
  --json                  以 JSON 输出部分命令的结果
  -h, --help              显示帮助
  -V, --version           显示版本

命令:
  versions [--refresh] [--limit N] [--type release|snapshot|all]
      列出 Minecraft 版本
  config [set <键> <值>]
      查看或修改配置（mirror / experimental-shared-storage / shared-method / curseforge-api-key /
      java-path / auto-download-java / username / account-type / ms-client-id / theme / accent / language /
      library-dir / min-memory / max-memory / concurrency）
  profile list
  profile create --name <名称> --mc <版本> [--loader vanilla|fabric|forge|neoforge] [--loader-version <版本>] [--id <ID>]
  profile show <id>
  profile update <id> [--name] [--mc] [--loader] [--loader-version] [--strategy copy|shared]
                     [--min-memory N] [--max-memory N] [--extra-arg ARG]... [--width W --height H]
                     [--no-resolution] [--java-path <路径>]
                     [--instance-dir <目录> | --reset-instance-dir]
  profile add-mod <id> <项目名> [--kind mod|resourcepack] [--source modrinth|curseforge]
                     [--channel release|beta|alpha] [--version-id <版本ID> --version-number <显示名>]
  profile import <id> <本地文件> [--kind mod|resourcepack] [--force]
      导入本地模组/资源包；会检查 MC 版本/加载器/适用侧/资源包格式，不匹配时默认拒绝，--force 强制导入
  profile import-library <id> <资源库哈希> [--kind mod|resourcepack] [--force]
      从内容寻址资源库选择已保存的模组/资源包导入当前配置（检查规则同上；支持哈希前缀）
  profile remove-mod <id> <序号|项目名> [--kind mod|resourcepack]
  profile resolve <id>
  profile install <id> [--force-resolve]
  profile launch <id> [--dry-run] [--no-auto-java]
  library stats [--json]
  library list [mod|resourcepack] [--limit N]
      列出资源库中的模组/资源包对象（模组标注适用侧：仅客户端 / 仅服务端 / 双端 / 未知）
  library import <本地文件>
      把本地模组/资源包保存到资源库（不立即关联 Profile；自动识别模组或资源包并记录适用侧/元数据）
  library rebuild-index
  java list
  java provision <component> [major]   下载 Mojang Java 运行时（如 java-runtime-delta 21）
  account list
  account login [--client-id <Azure应用ID>] [--expected-name <玩家名>] [--expected-uuid <UUID>] [--no-switch]
      使用 Microsoft 设备码登录正版账号（需要先在 Azure 注册公共客户端应用，见 docs/MSA_LOGIN.md）
  account use <账号ID|UUID|玩家名|offline>
  account refresh [账号]
  account remove <账号ID|UUID|玩家名>
  account status
  server versions <paper|purpur|fabric|forge|neoforge|vanilla> [--limit N]
  server builds <paper|purpur|fabric|forge|neoforge> <MC版本>
  server create --name <名称> --type <paper|purpur|fabric|forge|neoforge|vanilla> --mc <版本> [--build <构建/加载器版本>]
  server list
  server mods <id>
  server add-mod <id> <项目名> [--source modrinth|curseforge] [--channel release|beta|alpha]
  server import-mod <id> <本地文件> [--force]
  server import-library-mod <id> <资源库哈希> [--force]
      从资源库导入模组到 Fabric/Forge/NeoForge 服务端（检查版本/加载器/适用侧；不匹配需 --force）
  server remove-mod <id> <序号|项目名>
      服务端模组（仅 Fabric / Forge / NeoForge 服务端支持；本地导入会检查版本，不匹配需 --force）
  server delete <id> --yes
      删除服务端实例目录（包括世界存档、配置与已安装文件；不会删除资源库中的共享对象）
  server accept-eula <id> --yes
      显式同意 Minecraft EULA 并写入 eula=true（必须携带 --yes 表示你已阅读并同意）
  server start <id> [--memory MB]
      在启动器管理的子进程中启动服务端（自动校验 EULA/端口/文件/Java），当前终端流式显示日志，Ctrl+C 优雅发送 stop 停止
  server config <id> [选项...]
      查看或修改服务端常用配置（保存后写入 server.properties；内存配置写入 server.json 并用于启动命令 -Xms/-Xmx）：
      --motd <文本> --port <端口> --online-mode <true|false> --max-players <N>
      --view-distance <N> --simulation-distance <N> --difficulty <peaceful|easy|normal|hard>
      --gamemode <survival|creative|adventure|spectator> --pvp <true|false>
      --white-list <true|false> --enforce-whitelist <true|false> --allow-flight <true|false>
      --enable-command-block <true|false> --spawn-protection <N>
      --min-memory <MB> --max-memory <MB>    （服务端运行中无法修改，需先停止）
  server import-profile <profileId> [--name <名称>] [--force-keep <项目名>]... [--exclude <项目名>]...
      从游戏配置创建服务端：保留 MC 版本与加载器/加载器版本，自动过滤仅客户端模组与资源包，
      --force-keep 可强制保留指定的仅客户端模组，--exclude 可手动排除某些默认保留的模组（启动时若不匹配由服务端/加载器报错）
  world scan
  world list
  world import-profile <世界ID> <profileId> [--name <目标文件夹名>] [--overwrite]
  world import-server <世界ID> <serverId> [--overwrite]
  world remove <世界ID>
      世界由资源库管理但只记录路径引用（不复制世界文件）；导入时由目标配置/服务端发起复制，--overwrite 会先删除已存在的目标世界
  world backup <世界ID> [--force-running] [--seed <种子>]
      把世界复制备份到资源库（world-backups/），记录种子、体积、文件数等；来源正在运行时默认拒绝，--force-running 确认风险后强制备份；
      --seed 可手动指定种子（level.dat 未包含种子/解析失败时，同时保存为该世界记录的手动种子）
  world set-seed <世界ID> <种子>
  world set-seed <世界ID> --clear
      手动设置/清除世界记录的手动种子（level.dat 不含种子或解析失败时使用；手动种子优先于自动读取，清除后恢复自动读取）
  world backups
      列出资源库中的世界备份（备份 ID、种子、体积、文件数、创建时间、来源）
  world restore <备份ID> <profileId> [--name <目标文件夹名>] [--overwrite]
  world restore-server <备份ID> <serverId> [--overwrite]
  world delete-backup <备份ID>
      从资源库恢复/删除世界备份（恢复时 --overwrite 会先删除已存在的目标世界；删除备份不影响原始世界）
`;

class CliError extends Error {}

interface Args {
  positional: string[];
  opts: Record<string, string | boolean | string[]>;
}

function parseArgs(argv: string[], spec: { booleans?: string[]; multi?: string[] } = {}): Args {
  const positional: string[] = [];
  const opts: Record<string, string | boolean | string[]> = {};
  const booleans = new Set(spec.booleans ?? []);
  const multi = new Set(spec.multi ?? []);
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      let key = token.slice(2);
      let value: string | undefined;
      const eq = key.indexOf('=');
      if (eq >= 0) {
        value = key.slice(eq + 1);
        key = key.slice(0, eq);
      }
      if (booleans.has(key)) {
        opts[key] = value === undefined ? true : value !== 'false';
        continue;
      }
      if (value === undefined) {
        value = argv[++i];
        if (value === undefined) throw new CliError(`选项 --${key} 需要一个值`);
      }
      if (multi.has(key)) {
        const list = (opts[key] as string[] | undefined) ?? [];
        list.push(value);
        opts[key] = list;
      } else {
        opts[key] = value;
      }
      continue;
    }
    positional.push(token);
  }
  return { positional, opts };
}

function str(args: Args, key: string): string | undefined {
  const value = args.opts[key];
  if (typeof value === 'string') return value;
  return undefined;
}

function requiredStr(args: Args, key: string): string {
  const value = str(args, key);
  if (value === undefined || value === '') throw new CliError(`缺少必填选项 --${key}`);
  return value;
}

function bool(args: Args, key: string): boolean {
  return args.opts[key] === true || args.opts[key] === 'true';
}

function intOpt(args: Args, key: string): number | undefined {
  const value = str(args, key);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) throw new CliError(`选项 --${key} 需要整数，收到：${value}`);
  return parsed;
}

class ProgressPrinter {
  private lastLine = '';
  private lastTime = 0;
  private lastPhase = '';

  update(p: JobProgress): void {
    const now = Date.now();
    const phaseChanged = p.phase !== this.lastPhase;
    const isFinal = p.phase === 'done' || (p.done !== undefined && p.total !== undefined && p.done >= p.total);
    if (!phaseChanged && !isFinal && now - this.lastTime < 200) return;
    this.lastTime = now;
    this.lastPhase = p.phase;
    const parts: string[] = [`[${p.phase}]`, p.label];
    if (p.done !== undefined && p.total !== undefined) parts.push(`${p.done}/${p.total}`);
    if (p.bytesTotal && p.bytesTotal > 0) {
      const pct = Math.min(100, Math.round(((p.bytesDone ?? 0) / p.bytesTotal) * 100));
      parts.push(`${pct}% (${((p.bytesDone ?? 0) / 1048576).toFixed(1)}/${(p.bytesTotal / 1048576).toFixed(1)} MB)`);
    }
    const line = parts.join(' ');
    if (process.stderr.isTTY) {
      process.stderr.write(`\r${line.padEnd(Math.max(this.lastLine.length, line.length)).slice(0, 160)}`);
    } else if (phaseChanged || isFinal || p.label.includes('失败') || p.label.includes('完成')) {
      process.stderr.write(`${line}\n`);
    }
    this.lastLine = line;
  }

  finish(): void {
    if (process.stderr.isTTY && this.lastLine) process.stderr.write('\n');
    this.lastLine = '';
    this.lastPhase = '';
  }
}

function printLockSummary(profile: Profile): void {
  const loaderLabel = loaderDisplayName(profile.loader.type);
  console.log(`配置：${profile.name}（${profile.id}）`);
  console.log(`  Minecraft ${profile.minecraft} · 加载器 ${loaderLabel}${profile.loader.version ? ` ${profile.loader.version}` : profile.loader.type !== 'vanilla' ? '（自动）' : ''}`);
  console.log(`  存储策略：请求 ${profile.storage.strategy}（实际以实验性开关为准）`);
  const lock = profile.locked;
  if (!lock) {
    console.log('  状态：未解析（锁文件缺失）');
    return;
  }
  console.log(`  状态：已解析于 ${lock.resolvedAt}（平台 ${lock.platform}）`);
  console.log(`  生效版本：${lock.loader.effectiveVersionId} · 主类 ${lock.loader.mainClass}`);
  if (lock.loader.version) console.log(`  加载器版本：${loaderLabel} ${lock.loader.version}${lock.loader.profileSha1 ? `（profile sha1=${lock.loader.profileSha1.slice(0, 12)}…）` : ''}`);
  console.log(`  客户端：sha1=${lock.minecraft.client.sha1.slice(0, 12)}… size=${lock.minecraft.client.size}`);
  console.log(`  资源索引：${lock.minecraft.assetIndex.id}（sha1=${lock.minecraft.assetIndex.sha1.slice(0, 12)}…）`);
  console.log(`  Java：${lock.minecraft.java.component ?? '未知组件'} · 需要 Java ${lock.minecraft.java.majorVersion}`);
  console.log(`  依赖库：${lock.libraries.length} 个 classpath 库，${lock.natives.length} 个旧版 natives 包`);
  const printList = (title: string, items: Profile['locked'] extends undefined ? never : NonNullable<Profile['locked']>['mods']) => {
    console.log(`  ${title}（${items.length}）：`);
    if (items.length === 0) console.log('    （无）');
    for (const item of items) {
      const mode = item.mode === 'pinned' ? `手动固定` : `自动/${item.channel ?? 'release'}`;
      const dep = item.dependencyOf ? `  ← 依赖自 ${item.dependencyOf}` : '';
      console.log(`    - ${item.title}（${item.project}）→ ${item.versionNumber} [${item.versionType}] (${mode}) ${item.filename}${dep}`);
    }
  };
  printList('模组', lock.mods);
  printList('资源包', lock.resourcepacks);
}

function renderMirror(mirror: MirrorId): string {
  return mirror === 'bmclapi' ? 'bmclapi' : 'official';
}

async function openContext(globals: { dataDir: string; mirror?: MirrorId; logger: ReturnType<typeof createConsoleLogger> }): Promise<LauncherContext> {
  const ctx = await LauncherContext.open({
    dataDir: globals.dataDir,
    platform: detectPlatform(),
    launcherVersion: VERSION,
    logger: globals.logger,
  });
  if (globals.mirror) ctx.config.mirror = globals.mirror;
  return ctx;
}

function applyMirrorRuntime(ctx: LauncherContext, mirror: MirrorId | undefined): void {
  if (mirror) ctx.config.mirror = mirror;
}

async function cmdVersions(ctx: LauncherContext, argv: string[]): Promise<void> {
  const args = parseArgs(argv, { booleans: ['refresh'] });
  const limit = intOpt(args, 'limit') ?? 20;
  const type = str(args, 'type') ?? 'release';
  const result = await ctx.listVersions({ force: bool(args, 'refresh') });
  const filtered = result.versions.filter((v) => (type === 'all' ? true : type === 'snapshot' ? v.type !== 'release' : v.type === 'release'));
  console.log(`最新正式版：${result.latest.release} · 最新快照：${result.latest.snapshot}${result.stale ? '（离线缓存）' : ''}`);
  for (const v of filtered.slice(0, limit)) {
    console.log(`  ${v.id.padEnd(24)} ${v.type.padEnd(10)} ${v.releaseTime.slice(0, 10)}`);
  }
  console.log(`（共 ${filtered.length} 个，显示前 ${Math.min(limit, filtered.length)} 个）`);
}

const CONFIG_KEYS: Record<string, string> = {
  mirror: 'mirror (official | bmclapi)',
  'experimental-shared-storage': 'experimentalSharedStorage (true | false)',
  'shared-method': 'sharedStorageMethod (hardlink | symlink)',
  'curseforge-api-key': 'curseForgeApiKey',
  'java-path': 'java.path（留空字符串清除）',
  'auto-download-java': 'java.autoDownloadRuntime (true | false)',
  username: 'account.username（离线玩家名）',
  'account-type': 'account.type (offline | microsoft)',
  'ms-client-id': 'auth.msClientId（Azure 应用 Client ID）',
  theme: 'appearance.theme (dark | light | system)',
  accent: 'appearance.accent (emerald | blue | violet | amber | rose)',
  language: 'language (en | zh，桌面端界面语言，默认 en)',
  'library-dir': 'libraryDir（资源库目录；留空字符串恢复默认，不会自动迁移文件）',
  'min-memory': 'java.defaultMinMemoryMb',
  'max-memory': 'java.defaultMaxMemoryMb',
  concurrency: 'download.concurrency',
};

async function cmdConfig(ctx: LauncherContext, argv: string[]): Promise<void> {
  const args = parseArgs(argv);
  if (args.positional[0] === 'set') {
    const key = args.positional[1];
    const value = args.positional[2];
    if (!key || value === undefined) {
      throw new CliError(`用法：config set <键> <值>\n可用键：\n${Object.entries(CONFIG_KEYS).map(([k, v]) => `  ${k.padEnd(28)} ${v}`).join('\n')}`);
    }
    let patch: Parameters<LauncherContext['updateConfig']>[0];
    switch (key) {
      case 'mirror':
        if (value !== 'official' && value !== 'bmclapi') throw new CliError('mirror 只能是 official 或 bmclapi');
        patch = { mirror: value };
        break;
      case 'experimental-shared-storage': {
        const enabled = value === 'true' || value === '1';
        if (enabled) {
          console.log('警告：开启实验性共享存储后，多个实例将共享只读资源对象（硬链接/符号链接）。');
          console.log('      手动修改共享文件可能影响其他实例；复制/移动文件前请先关闭共享或使用导出。');
        }
        patch = { experimentalSharedStorage: enabled };
        break;
      }
      case 'shared-method':
        if (value !== 'hardlink' && value !== 'symlink') throw new CliError('shared-method 只能是 hardlink 或 symlink');
        patch = { sharedStorageMethod: value };
        break;
      case 'curseforge-api-key':
        patch = { curseForgeApiKey: value };
        break;
      case 'java-path':
        patch = { java: { path: value.trim() ? value.trim() : null } };
        break;
      case 'auto-download-java':
        patch = { java: { autoDownloadRuntime: value === 'true' || value === '1' } };
        break;
      case 'username':
        patch = { account: { username: value } };
        break;
      case 'account-type':
        if (value !== 'offline' && value !== 'microsoft') throw new CliError('account-type 只能是 offline 或 microsoft');
        patch = { account: { type: value } };
        break;
      case 'ms-client-id':
        patch = { auth: { msClientId: value } };
        break;
      case 'theme':
        if (value !== 'dark' && value !== 'light' && value !== 'system') throw new CliError('theme 只能是 dark、light 或 system');
        patch = { appearance: { theme: value as ThemeMode } };
        break;
      case 'accent':
        if (!['emerald', 'blue', 'violet', 'amber', 'rose'].includes(value)) throw new CliError('accent 只能是 emerald、blue、violet、amber 或 rose');
        patch = { appearance: { accent: value as AccentColor } };
        break;
      case 'language':
        if (value !== 'en' && value !== 'zh') throw new CliError('language 只能是 en 或 zh');
        patch = { language: value };
        break;
      case 'library-dir':
        patch = { libraryDir: value.trim() ? value.trim() : null };
        console.log(value.trim() ? '已设置资源库目录（不会自动迁移文件：请手动移动 library 目录内容，或使用桌面端“目录设置 → 迁移”）。' : '已恢复默认资源库目录（<数据目录>/library）。');
        break;
      case 'min-memory':
        patch = { java: { defaultMinMemoryMb: Number(value) } };
        break;
      case 'max-memory':
        patch = { java: { defaultMaxMemoryMb: Number(value) } };
        break;
      case 'concurrency':
        patch = { download: { concurrency: Number(value) } };
        break;
      default:
        throw new CliError(`未知配置键：${key}\n可用键：\n${Object.entries(CONFIG_KEYS).map(([k, v]) => `  ${k.padEnd(28)} ${v}`).join('\n')}`);
    }
    const next = await ctx.updateConfig(patch);
    console.log(`已更新配置（${ctx.dataDir}/config.json）：${key} = ${key === 'curseforge-api-key' ? (next.curseForgeApiKey ? '（已设置）' : '（空）') : String(value)}`);
    return;
  }
  console.log(JSON.stringify(ctx.config, null, 2));
  const config = ctx.config as LauncherConfig;
  console.log(`\n默认值：mirror=${DEFAULT_CONFIG.mirror}，experimentalSharedStorage=${DEFAULT_CONFIG.experimentalSharedStorage}`);
  if (config.experimentalSharedStorage) {
    console.log('注意：实验性共享存储当前处于开启状态。手动修改共享文件可能影响其他实例；复制/移动前请先关闭共享或使用导出。');
  }
}

async function cmdProfile(ctx: LauncherContext, argv: string[]): Promise<void> {
  const sub = argv[0];
  const rest = argv.slice(1);
  const printer = new ProgressPrinter();
  if (sub === 'list' || sub === undefined) {
    const { profiles, errors } = await ctx.listProfiles();
    if (profiles.length === 0) console.log('（还没有配置，使用 profile create 创建）');
    for (const p of profiles) {
      const lock = p.locked;
      const mods = lock?.mods.map((m) => `${m.project}@${m.versionNumber}`).join(', ') ?? '—';
      console.log(`${p.id.padEnd(22)} ${p.name} · MC ${p.minecraft} · ${loaderDisplayName(p.loader.type)} ${p.loader.version ?? ''} · ${lock ? '已解析' : '未解析'} · 模组: ${mods}`);
    }
    for (const e of errors) console.error(`警告：${e.message}`);
    return;
  }
  if (sub === 'create') {
    const args = parseArgs(rest);
    const loader = (str(args, 'loader') ?? 'vanilla') as LoaderType;
    try {
      const profile = await ctx.createProfile(
        {
          name: requiredStr(args, 'name'),
          id: str(args, 'id'),
          minecraft: requiredStr(args, 'mc'),
          loaderType: loader,
          loaderVersion: str(args, 'loader-version'),
        },
        { onProgress: (p) => printer.update(p) },
      );
      printer.finish();
      printLockSummary(profile);
    } catch (error) {
      printer.finish();
      throw error;
    }
    return;
  }
  if (sub === 'show') {
    const id = rest[0];
    if (!id) throw new CliError('用法：profile show <id>');
    const profile = await ctx.getProfile(id);
    console.log(JSON.stringify(profile, null, 2));
    console.log('');
    printLockSummary(profile);
    return;
  }
  if (sub === 'delete') {
    const id = rest[0];
    if (!id) throw new CliError('用法：profile delete <id>');
    await ctx.deleteProfile(id);
    console.log(`已删除配置 ${id}（实例目录与资源库对象不会被自动删除）`);
    return;
  }
  if (sub === 'update') {
    const args = parseArgs(rest, { booleans: ['no-resolution', 'reset-instance-dir'], multi: ['extra-arg'] });
    const id = args.positional[0];
    if (!id) throw new CliError('用法：profile update <id> [选项]');
    const patch: Parameters<LauncherContext['updateProfile']>[1] = {};
    if (bool(args, 'reset-instance-dir')) patch.instanceDir = null;
    else if (str(args, 'instance-dir')) patch.instanceDir = nodePath.resolve(str(args, 'instance-dir')!);
    if (str(args, 'name')) patch.name = str(args, 'name');
    if (str(args, 'mc')) patch.minecraft = str(args, 'mc');
    if (str(args, 'loader') || str(args, 'loader-version')) {
      const current = await ctx.getProfile(id);
      patch.loader = {
        type: (str(args, 'loader') ?? current.loader.type) as LoaderType,
        version: str(args, 'loader-version') ?? current.loader.version,
      };
    }
    if (str(args, 'strategy')) {
      const strategy = str(args, 'strategy');
      if (strategy !== 'copy' && strategy !== 'shared') throw new CliError('--strategy 只能是 copy 或 shared');
      patch.storage = { strategy };
    }
    const java: NonNullable<Parameters<LauncherContext['updateProfile']>[1]['java']> = {};
    if (intOpt(args, 'min-memory') !== undefined) java.minMemoryMb = intOpt(args, 'min-memory');
    if (intOpt(args, 'max-memory') !== undefined) java.maxMemoryMb = intOpt(args, 'max-memory');
    if (args.opts['extra-arg'] !== undefined) java.extraArgs = (args.opts['extra-arg'] as string[]) ?? [];
    if (str(args, 'java-path') !== undefined) java.path = str(args, 'java-path')!.trim() || undefined;
    if (Object.keys(java).length > 0) patch.java = java;
    if (bool(args, 'no-resolution')) patch.resolution = null;
    else if (intOpt(args, 'width') !== undefined || intOpt(args, 'height') !== undefined) {
      patch.resolution = { width: intOpt(args, 'width') ?? 854, height: intOpt(args, 'height') ?? 480 };
    }
    const profile = await ctx.updateProfile(id, patch, { onProgress: (p) => printer.update(p) });
    printer.finish();
    printLockSummary(profile);
    return;
  }
  if (sub === 'add-mod') {
    const args = parseArgs(rest);
    const id = args.positional[0];
    const project = args.positional[1];
    if (!id || !project) throw new CliError('用法：profile add-mod <id> <项目名> [选项]');
    const kind = (str(args, 'kind') ?? 'mod') as 'mod' | 'resourcepack';
    const source = (str(args, 'source') ?? 'modrinth') as 'modrinth' | 'curseforge';
    const versionId = str(args, 'version-id');
    const requirement: Parameters<LauncherContext['addRequirement']>[2] = {
      source,
      project,
      mode: versionId ? 'pinned' : 'auto',
      channel: (str(args, 'channel') ?? 'release') as 'release' | 'beta' | 'alpha',
    };
    if (versionId) {
      requirement.pinnedVersionId = versionId;
      requirement.pinnedVersionNumber = str(args, 'version-number');
    }
    try {
      const profile = await ctx.addRequirement(id, kind, requirement, { onProgress: (p) => printer.update(p) });
      printer.finish();
      printLockSummary(profile);
    } catch (error) {
      printer.finish();
      throw error;
    }
    return;
  }
  if (sub === 'import') {
    const args = parseArgs(rest, { booleans: ['force'] });
    const id = args.positional[0];
    const file = args.positional[1];
    if (!id || !file) throw new CliError('用法：profile import <id> <本地文件> [--kind mod|resourcepack] [--force]');
    const kind = (str(args, 'kind') ?? 'mod') as 'mod' | 'resourcepack';
    if (kind !== 'mod' && kind !== 'resourcepack') throw new CliError('--kind 只能是 mod 或 resourcepack');
    const filePath = nodePath.resolve(file);
    try {
      const preview = await ctx.inspectImport(id, kind, filePath);
      const i = preview.inspection;
      console.log(`文件：${i.filename}（${(i.size / 1024).toFixed(1)} KB，sha1=${i.sha1.slice(0, 12)}…）`);
      console.log(`类型：${kind === 'mod' ? '模组' : '资源包'} · 识别格式：${i.format}${i.modId ? ` · modId=${i.modId}` : ''}${i.version ? ` · 版本=${i.version}` : ''}`);
      if (i.mcConstraint) console.log(`声明的 Minecraft 版本约束：${i.mcConstraint}`);
      if (i.loaderConstraint) console.log(`声明的加载器版本约束：${i.loaderConstraint}`);
      if (i.packFormat !== undefined) {
        console.log(`资源包格式：${i.packFormat}${i.supportedFormats && i.supportedFormats.min !== i.supportedFormats.max ? `（支持 ${i.supportedFormats.min}–${i.supportedFormats.max}）` : ''}`);
      }
      for (const note of i.notes) console.log(`提示：${note}`);
      if (i.compatible) {
        console.log('版本检查：兼容当前配置');
      } else {
        console.log('版本检查：不兼容当前配置');
        for (const reason of i.reasons) console.log(`  - ${reason}`);
        if (!bool(args, 'force')) {
          console.log('未指定 --force，未导入。确认要强制导入请重新运行并加 --force（启动时若确实不匹配将由游戏/加载器报错）。');
          return;
        }
        console.log('已指定 --force：将强制导入（不兼容文件在启动时若确实不匹配会由游戏/加载器报错）。');
      }
      const result = await ctx.importLocalFile(id, kind, filePath, { force: bool(args, 'force'), onProgress: (p) => printer.update(p) });
      printer.finish();
      console.log(i.compatible ? '导入成功。' : '已强制导入（不兼容文件）。');
      printLockSummary(result.profile);
    } catch (error) {
      printer.finish();
      throw error;
    }
    return;
  }
  if (sub === 'import-library') {
    const args = parseArgs(rest, { booleans: ['force'] });
    const id = args.positional[0];
    const ref = args.positional[1];
    if (!id || !ref) throw new CliError('用法：profile import-library <id> <资源库哈希> [--kind mod|resourcepack] [--force]');
    const kind = (str(args, 'kind') ?? 'mod') as ImportKind;
    if (kind !== 'mod' && kind !== 'resourcepack') throw new CliError('--kind 只能是 mod 或 resourcepack');
    try {
      const hash = await resolveLibraryHash(ctx, ref, kind);
      const preview = await ctx.inspectLibraryImport(id, kind, hash);
      const i = preview.inspection;
      console.log(`资源库对象：${hash.slice(0, 12)}… → ${i.filename}（${(i.size / 1024).toFixed(1)} KB）`);
      console.log(`类型：${kind === 'mod' ? '模组' : '资源包'} · 识别格式：${i.format}${i.modId ? ` · modId=${i.modId}` : ''}${i.version ? ` · 版本=${i.version}` : ''}${kind === 'mod' ? ` · 适用侧=${modSideLabel(i.side)}` : ''}`);
      if (i.mcConstraint) console.log(`声明的 Minecraft 版本约束：${i.mcConstraint}`);
      if (i.loaderConstraint) console.log(`声明的加载器版本约束：${i.loaderConstraint}`);
      for (const note of i.notes) console.log(`提示：${note}`);
      if (i.compatible) {
        console.log('版本检查：兼容当前配置');
      } else {
        console.log('版本检查：不兼容当前配置');
        for (const reason of i.reasons) console.log(`  - ${reason}`);
        if (!bool(args, 'force')) {
          console.log('未指定 --force，未导入。确认要强制导入请重新运行并加 --force（启动时若确实不匹配将由游戏/加载器报错）。');
          return;
        }
        console.log('已指定 --force：将强制导入（不兼容文件在启动时若确实不匹配会由游戏/加载器报错）。');
      }
      const result = await ctx.importLibraryObject(id, kind, hash, { force: bool(args, 'force'), onProgress: (p) => printer.update(p) });
      printer.finish();
      console.log(i.compatible ? '已从资源库导入。' : '已从资源库强制导入（不兼容文件）。');
      printLockSummary(result.profile);
    } catch (error) {
      printer.finish();
      throw error;
    }
    return;
  }
  if (sub === 'remove-mod') {
    const args = parseArgs(rest);
    const id = args.positional[0];
    const target = args.positional[1];
    if (!id || target === undefined) throw new CliError('用法：profile remove-mod <id> <序号|项目名>');
    const kind = (str(args, 'kind') ?? 'mod') as 'mod' | 'resourcepack';
    const profile = await ctx.getProfile(id);
    const list = kind === 'mod' ? profile.mods : profile.resourcepacks;
    let index = list.findIndex((m) => m.project.toLowerCase() === target.toLowerCase() || m.title?.toLowerCase() === target.toLowerCase());
    if (index < 0 && /^\d+$/.test(target)) index = Number(target);
    if (index < 0 || index >= list.length) throw new CliError(`未找到要移除的${kind === 'mod' ? '模组' : '资源包'}：${target}`);
    try {
      const updated = await ctx.removeRequirement(id, kind, index, { onProgress: (p) => printer.update(p) });
      printer.finish();
      printLockSummary(updated);
    } catch (error) {
      printer.finish();
      throw error;
    }
    return;
  }
  if (sub === 'resolve') {
    const id = rest[0];
    if (!id) throw new CliError('用法：profile resolve <id>');
    try {
      const profile = await ctx.resolveProfile(id, { onProgress: (p) => printer.update(p) });
      printer.finish();
      printLockSummary(profile);
    } catch (error) {
      printer.finish();
      throw error;
    }
    return;
  }
  if (sub === 'install') {
    const args = parseArgs(rest, { booleans: ['force-resolve'] });
    const id = args.positional[0];
    if (!id) throw new CliError('用法：profile install <id>');
    try {
      const report = await ctx.installProfile(id, { forceResolve: bool(args, 'force-resolve'), onProgress: (p) => printer.update(p) });
      printer.finish();
      console.log(
        `安装完成：策略 ${report.strategy}，共 ${report.totalFiles} 个文件（新下载 ${report.downloaded}，复用 ${report.skipped}，物化 ${report.materialized}，未变 ${report.unchanged}，移除过期 ${report.removed}），耗时 ${(report.durationMs / 1000).toFixed(1)}s`,
      );
      const profile = await ctx.getProfile(id);
      console.log(`实例目录：${await ctx.getInstanceDir(id)}`);
      void profile;
    } catch (error) {
      printer.finish();
      throw error;
    }
    return;
  }
  if (sub === 'launch') {
    const args = parseArgs(rest, { booleans: ['dry-run', 'no-auto-java'] });
    const id = args.positional[0];
    if (!id) throw new CliError('用法：profile launch <id> [--dry-run]');
    const dryRun = bool(args, 'dry-run');
    try {
      const handle = await ctx.launchProfile(id, {
        dryRun,
        autoDownloadJava: !bool(args, 'no-auto-java'),
        onProgress: (p) => {
          if (!dryRun) printer.update(p);
        },
        onLog: (line) => {
          if (dryRun) console.log(line);
          else console.log(line);
        },
        onState: (state, info) => {
          if (dryRun) return;
          if (state !== 'exited' && info?.message) {
            printer.update({ phase: state, label: info.message });
          }
        },
      });
      if (dryRun) {
        console.log('\n[命令]（访问令牌已脱敏为 ***）');
        console.log(describeCommandForLog(handle.command));
        return;
      }
      printer.finish();
      const exit = await handle.exit;
      process.exitCode = exit.code ?? 0;
    } catch (error) {
      printer.finish();
      throw error;
    }
    return;
  }
  throw new CliError(`未知的 profile 子命令：${sub}\n使用 lumen --help 查看用法。`);
}

async function resolveLibraryHash(ctx: LauncherContext, ref: string, kind: ImportKind): Promise<string> {
  const files = await ctx.listLibraryFiles(kind);
  const lower = ref.trim().toLowerCase();
  const exact = files.find((f) => f.hash.toLowerCase() === lower);
  if (exact) return exact.hash;
  const matches = files.filter((f) => f.hash.toLowerCase().startsWith(lower));
  if (matches.length === 1) return matches[0]!.hash;
  if (matches.length === 0) {
    throw new CliError(`资源库中没有匹配的${kind === 'mod' ? '模组' : '资源包'}对象：${ref}（可用 lumen library list ${kind} 查看哈希）`);
  }
  throw new CliError(`资源库哈希前缀「${ref}」匹配到 ${matches.length} 个对象，请输入更长的前缀或完整哈希`);
}

async function cmdLibrary(ctx: LauncherContext, argv: string[]): Promise<void> {
  const sub = argv[0];
  const rest = argv.slice(1);
  if (sub === 'stats' || sub === undefined) {
    const stats = await ctx.libraryStats();
    console.log(`资源库：${stats.totalObjects} 个对象，共 ${(stats.totalBytes / 1048576).toFixed(1)} MB，其中 ${stats.usedObjects} 个被 Profile 引用`);
    console.log(`引用计数计算时间：${stats.usageComputedAt}`);
    console.log('（引用计数仅用于展示“被 N 个 Profile 使用”，不参与自动删除或磁盘回收）');
    const byKind = new Map<string, { count: number; bytes: number }>();
    for (const e of stats.entries) {
      const item = byKind.get(e.kind) ?? { count: 0, bytes: 0 };
      item.count++;
      item.bytes += e.size ?? 0;
      byKind.set(e.kind, item);
    }
    for (const [kind, item] of [...byKind.entries()].sort()) {
      console.log(`  ${kind.padEnd(18)} ${String(item.count).padStart(5)} 个  ${(item.bytes / 1048576).toFixed(1)} MB`);
    }
    const shared = stats.entries.filter((e) => e.usageCount > 1).slice(0, 10);
    if (shared.length > 0) {
      console.log('被多个 Profile 使用的资源（示例）：');
      for (const e of shared) console.log(`  ${e.kind.padEnd(12)} ${e.hash.slice(0, 12)}… 被 ${e.usageCount} 个 Profile 使用：${e.profiles.map((p) => p.name).join('、')}`);
    }
    return;
  }
  if (sub === 'list') {
    const args = parseArgs(rest);
    const kind = (args.positional[0] ?? 'mod') as ImportKind;
    if (kind !== 'mod' && kind !== 'resourcepack') throw new CliError('用法：library list [mod|resourcepack] [--limit N]');
    const limit = intOpt(args, 'limit') ?? 30;
    const files = await ctx.listLibraryFiles(kind);
    const label = kind === 'mod' ? '模组' : '资源包';
    console.log(`资源库中的${label}对象（共 ${files.length} 个，显示前 ${Math.min(limit, files.length)} 个）：`);
    for (const f of files.slice(0, limit)) {
      const side = kind === 'mod' ? `[${modSideLabel(f.side)}] ` : '';
      const meta = f.modId || f.version ? ` (${[f.modId, f.version].filter(Boolean).join(' ')})` : '';
      console.log(`  ${f.hash}  ${(f.size / 1024).toFixed(0)} KB  ${side}${f.name ?? '（未命名）'}${meta} · ${f.source ?? '未知来源'}`);
    }
    if (files.length > 0) console.log('提示：可用 lumen profile import-library <id> <哈希> 或 lumen server import-library-mod <id> <哈希> 从资源库导入。');
    return;
  }
  if (sub === 'import') {
    const args = parseArgs(rest);
    const file = args.positional[0];
    if (!file) throw new CliError('用法：library import <本地文件>');
    const filePath = nodePath.resolve(file);
    const result = await ctx.importFileToLibrary(filePath);
    const i = result.inspection;
    const kindLabel = result.kind === 'mod' ? '模组' : '资源包';
    console.log(`已导入资源库：${result.filename}（${kindLabel}，${(i.size / 1024).toFixed(1)} KB，sha1=${i.sha1.slice(0, 12)}…）`);
    console.log(`  资源库哈希：${result.hash}`);
    console.log(`  识别格式：${i.format}${i.modId ? ` · modId=${i.modId}` : ''}${i.version ? ` · 版本=${i.version}` : ''}${result.kind === 'mod' ? ` · 适用侧=${modSideLabel(i.side)}` : ''}`);
    if (i.mcConstraint) console.log(`  声明的 MC 版本约束：${i.mcConstraint}`);
    console.log('  文件已保存到内容寻址资源库（未关联任何 Profile/服务端）。可用 profile import-library 或 server import-library-mod 导入。');
    return;
  }
  if (sub === 'rebuild-index') {
    const result = await ctx.rebuildIndex();
    console.log(`重建索引完成：扫描 ${result.rebuild.scanned} 个对象（${(result.rebuild.totalBytes / 1048576).toFixed(1)} MB），新增 ${result.rebuild.added}，更新 ${result.rebuild.updated}，索引中已不存在 ${result.rebuild.droppedFromIndex}，校验损坏 ${result.rebuild.corrupted.length}`);
    if (result.rebuild.corrupted.length > 0) {
      console.log(`已标记为损坏的对象（不会自动删除）：${result.rebuild.corrupted.slice(0, 10).join('、')}`);
    }
    console.log('引用计数已按当前全部 Profile 重新扫描；未删除任何资源文件。');
    return;
  }
  throw new CliError(`未知的 library 子命令：${sub}`);
}

async function cmdJava(ctx: LauncherContext, argv: string[]): Promise<void> {
  const sub = argv[0] ?? 'list';
  if (sub === 'provision') {
    const component = argv[1] ?? 'java-runtime-epsilon';
    const majorRaw = argv[2];
    const major = majorRaw ? Number(majorRaw) : undefined;
    if (major !== undefined && !Number.isInteger(major)) throw new CliError('用法：java provision <component> [major]');
    const printer = new ProgressPrinter();
    try {
      const rt = await ctx.runtime.provision(component, major, { onProgress: (p) => printer.update(p) });
      printer.finish();
      console.log(`已准备 Java 运行时：${rt.component} ${rt.versionName}（Java ${rt.majorVersion}）`);
      console.log(`  可执行文件：${rt.javaPath}`);
    } catch (error) {
      printer.finish();
      throw error;
    }
    return;
  }
  if (sub !== 'list') throw new CliError(`未知的 java 子命令：${sub}`);
  const javas = await ctx.detectJavas();
  console.log('发现的 Java：');
  if (javas.length === 0) console.log('  （未找到）');
  for (const j of javas) console.log(`  Java ${String(j.major).padEnd(3)} ${j.version.padEnd(10)} ${j.path}`);
  const runtimes = await ctx.listProvisionedRuntimes();
  console.log('已下载的 Mojang 运行时：');
  if (runtimes.length === 0) console.log('  （无）');
  for (const rt of runtimes) console.log(`  ${rt.component} ${rt.versionName} (Java ${rt.majorVersion}) → ${rt.javaPath}`);
}

async function resolveAccountRef(ctx: LauncherContext, ref: string): Promise<string> {
  const { accounts } = await ctx.listAccounts();
  const lower = ref.toLowerCase();
  const norm = lower.replace(/-/g, '');
  const found = accounts.find((a) => a.id.toLowerCase() === lower || a.uuid.replace(/-/g, '') === norm || a.name.toLowerCase() === lower);
  if (!found) {
    throw new LauncherError(`找不到账号「${ref}」`, {
      code: 'ACCOUNT_NOT_FOUND',
      suggestion: '运行 lumen account list 查看已登录的账号。',
    });
  }
  return found.id;
}

async function cmdAccount(ctx: LauncherContext, argv: string[]): Promise<void> {
  const sub = argv[0] ?? 'status';
  const rest = argv.slice(1);
  if (sub === 'list' || sub === 'status') {
    const { accounts, activeAccountId } = await ctx.listAccounts();
    const mode = ctx.config.account.type;
    console.log(`当前账号模式：${mode === 'microsoft' ? 'Microsoft 正版账号' : '离线账号'}${mode === 'offline' ? `（${ctx.config.account.username}）` : ''}`);
    const clientId = ctx.authService.getClientId();
    console.log(`Microsoft 应用 Client ID：${clientId ? `${clientId.slice(0, 8)}…（已配置）` : '未配置（config set ms-client-id <ID>，或环境变量 LUMEN_MS_CLIENT_ID）'}`);
    if (accounts.length === 0) {
      console.log('已登录的 Microsoft 账号：（无）');
      return;
    }
    console.log('已登录的 Microsoft 账号：');
    for (const a of accounts) {
      const active = a.id === activeAccountId ? ' [当前活跃]' : '';
      const exp = a.minecraftTokenExpiresAt ? ` · 令牌到期 ${a.minecraftTokenExpiresAt}` : '';
      console.log(`  ${a.name}  ${a.uuid}  xuid=${a.xuid ?? '—'}${active}${exp}`);
    }
    return;
  }
  if (sub === 'login') {
    const args = parseArgs(rest, { booleans: ['no-switch'] });
    const clientIdArg = str(args, 'client-id');
    if (clientIdArg) {
      await ctx.updateConfig({ auth: { msClientId: clientIdArg } });
      ctx.logger.info('已保存 Microsoft 应用 Client ID 到配置');
    }
    const expectedName = str(args, 'expected-name');
    const expectedUuid = str(args, 'expected-uuid');
    const controller = new AbortController();
    const onSigint = () => controller.abort();
    process.once('SIGINT', onSigint);
    try {
      const info = await ctx.authService.startDeviceCode({ signal: controller.signal });
      console.log('');
      console.log(`请在浏览器中打开：${info.verificationUri}`);
      console.log(`并输入设备码：${info.userCode}`);
      console.log(`（设备码 ${Math.round(info.expiresInSeconds / 60)} 分钟内有效。登录在微软官方页面完成，启动器不会接触你的密码；按 Ctrl+C 可取消。）`);
      console.log('');
      const account = await ctx.authService.completeDeviceLogin(info, {
        signal: controller.signal,
        onStatus: (line) => console.log(`[account] ${line}`),
        expected: expectedName || expectedUuid ? { name: expectedName, uuid: expectedUuid } : undefined,
      });
      console.log(`登录成功：${account.name}（UUID ${account.uuid}${account.xuid ? `，XUID ${account.xuid}` : ''}）`);
      if (!bool(args, 'no-switch')) {
        await ctx.updateConfig({ account: { type: 'microsoft' } });
        console.log('已切换为使用该正版账号启动游戏。');
      } else {
        console.log('账号已保存并设为活跃 Microsoft 账号；当前启动仍使用原账号模式（--no-switch）。');
      }
    } finally {
      process.removeListener('SIGINT', onSigint);
    }
    return;
  }
  if (sub === 'use') {
    const target = rest[0];
    if (!target) throw new CliError('用法：account use <账号ID|UUID|玩家名|offline>');
    if (target.toLowerCase() === 'offline') {
      await ctx.updateConfig({ account: { type: 'offline' } });
      console.log(`已切换为离线账号：${ctx.config.account.username}`);
      return;
    }
    const id = await resolveAccountRef(ctx, target);
    await ctx.setActiveAccount(id);
    await ctx.updateConfig({ account: { type: 'microsoft' } });
    console.log(`已切换为 Microsoft 正版账号：${target}`);
    return;
  }
  if (sub === 'refresh') {
    const ref = rest[0];
    let id: string;
    if (ref) {
      id = await resolveAccountRef(ctx, ref);
    } else {
      const { activeAccountId } = await ctx.listAccounts();
      if (!activeAccountId) throw new CliError('没有活跃的 Microsoft 账号，请先运行 account login 或 account use');
      id = activeAccountId;
    }
    const account = await ctx.authService.refreshAccount(id);
    console.log(`已刷新账号 ${account.name}（${account.uuid}），新令牌到期时间：${account.minecraftTokenExpiresAt ?? '未知'}`);
    return;
  }
  if (sub === 'remove') {
    const ref = rest[0];
    if (!ref) throw new CliError('用法：account remove <账号ID|UUID|玩家名>');
    const id = await resolveAccountRef(ctx, ref);
    const result = await ctx.removeAccount(id);
    console.log(`已移除账号。剩余账号：${result.accounts.map((a) => a.name).join('、') || '（无）'}`);
    return;
  }
  throw new CliError(`未知的 account 子命令：${sub}`);
}

async function cmdServer(ctx: LauncherContext, argv: string[]): Promise<void> {
  const sub = argv[0];
  const rest = argv.slice(1);
  const printer = new ProgressPrinter();
  const supportedTypes = ['paper', 'purpur', 'fabric', 'forge', 'neoforge', 'vanilla'];
  if (sub === 'versions') {
    const args = parseArgs(rest);
    const type = (args.positional[0] ?? 'paper') as ServerType;
    const limit = intOpt(args, 'limit') ?? 15;
    if (!supportedTypes.includes(type)) throw new CliError('服务端类型只能是 paper、purpur、fabric、forge、neoforge 或 vanilla');
    const versions = await ctx.serverVersions(type);
    console.log(`${type} 支持的版本（前 ${Math.min(limit, versions.length)} / 共 ${versions.length} 个）：`);
    for (const v of versions.slice(0, limit)) console.log(`  ${v}`);
    return;
  }
  if (sub === 'builds') {
    const type = rest[0] as ServerType;
    const mc = rest[1];
    if (!type || !mc) throw new CliError('用法：server builds <paper|purpur|fabric|forge|neoforge> <MC版本>');
    if (!supportedTypes.includes(type)) throw new CliError('服务端类型只能是 paper、purpur、fabric、forge、neoforge 或 vanilla');
    if (type === 'vanilla') {
      console.log('vanilla 没有构建号（直接使用 Mojang 官方服务端 jar）。');
      return;
    }
    const builds = await ctx.serverBuilds(type, mc);
    if (builds.length === 0) console.log(`（${type} 没有适用于 MC ${mc} 的构建）`);
    for (const b of builds.slice(0, 30)) console.log(`  ${b.build}${b.channel ? ` (${b.channel})` : ''}`);
    return;
  }
  if (sub === 'create') {
    const args = parseArgs(rest);
    const type = requiredStr(args, 'type') as ServerType;
    if (!supportedTypes.includes(type)) throw new CliError('--type 只能是 paper、purpur、fabric、forge、neoforge 或 vanilla');
    try {
      const details = await ctx.createServer(
        { name: requiredStr(args, 'name'), type, minecraft: requiredStr(args, 'mc'), build: str(args, 'build') },
        { onProgress: (p) => printer.update(p) },
      );
      printer.finish();
      console.log(`已创建服务端「${details.name}」（${details.id}）`);
      console.log(`  类型：${details.type} · MC ${details.minecraft} · ${details.loaderVersion ? `加载器 ${details.loaderVersion}` : `构建 ${details.build}`}${details.javaMajor ? ` · 需要 Java ${details.javaMajor}+` : ''}`);
      console.log(`  目录：${details.dir}`);
      if (details.launch.kind === 'jar') {
        console.log(`  Jar：${details.launch.jarFile}（${details.hashes ? `${details.hashes.algo}=${details.hashes.primary.slice(0, 12)}…` : '由安装器生成'}）`);
      } else {
        console.log(`  启动参数：@${details.launch.winArgsFile}（Windows）/ @${details.launch.unixArgsFile}（Linux/macOS）`);
      }
      if (details.type === 'fabric' || details.type === 'forge' || details.type === 'neoforge') {
        console.log('  支持模组：lumen server add-mod / import-mod（Modrinth、CurseForge 或本地文件）');
      }
      console.log(`  server.properties 与 eula.txt 模板已生成。EULA 当前状态：${details.eulaState === 'declined' ? '未同意（eula=false）' : details.eulaState}`);
      console.log('  本启动器不会代替你同意 EULA。阅读 https://aka.ms/MinecraftEULA 后，可运行：');
      console.log(`    lumen server accept-eula ${details.id} --yes`);
    } catch (error) {
      printer.finish();
      throw error;
    }
    return;
  }
  if (sub === 'list' || sub === undefined) {
    const list = await ctx.listServers();
    if (list.length === 0) console.log('（还没有服务端实例，使用 server create 创建）');
    for (const s of list) {
      const ver = s.loaderVersion ?? `#${s.build}`;
      const mods = s.lockedMods.length > 0 ? ` · 模组 ${s.mods.length}（已安装 ${s.lockedMods.length}）` : '';
      console.log(`${s.id.padEnd(20)} ${s.name} · ${s.type} ${s.minecraft} ${ver} · 端口 ${s.port}${mods} · EULA: ${s.eulaState} · ${s.dir}`);
    }
    return;
  }
  if (sub === 'delete') {
    const args = parseArgs(rest, { booleans: ['yes'] });
    const id = args.positional[0];
    if (!id) throw new CliError('用法：server delete <id> --yes');
    const details = await ctx.getServer(id);
    if (!bool(args, 'yes')) {
      throw new LauncherError('尚未确认删除服务端实例', {
        code: 'DELETE_CONFIRMATION_REQUIRED',
        suggestion: `将删除目录 ${details.dir}（包括世界存档、配置、已安装的库与模组文件）。确认后请重新运行并携带 --yes。资源库中的共享对象不会被删除。`,
      });
    }
    await ctx.deleteServer(id, { confirmed: true });
    console.log(`已删除服务端「${details.name}」（${id}）：${details.dir}`);
    console.log('资源库（library/objects）中的共享对象未被删除。');
    return;
  }
  if (sub === 'mods') {
    const id = rest[0];
    if (!id) throw new CliError('用法：server mods <id>');
    const details = await ctx.getServer(id);
    if (details.mods.length === 0) {
      console.log(`服务端「${details.name}」还没有声明任何模组。`);
    } else {
      console.log(`服务端「${details.name}」的模组需求（${details.mods.length} 个，已锁定 ${details.lockedMods.length} 个文件）：`);
      details.mods.forEach((m, i) => {
        const localMark = m.source === 'local' ? (m.local?.allowIncompatible ? ' [本地导入·强制]' : ' [本地导入]') : '';
        const shownVer = m.local?.version ?? m.pinnedVersionNumber;
        console.log(`  [${i + 1}] ${m.title ?? m.project}（${m.source}${shownVer ? ` ${shownVer}` : ''}）${localMark}`);
      });
      for (const locked of details.lockedMods) {
        console.log(`    - ${locked.filename}（${locked.title} ${locked.versionNumber}${locked.dependencyOf ? `，依赖自 ${locked.dependencyOf}` : ''}）`);
      }
    }
    return;
  }
  if (sub === 'add-mod') {
    const args = parseArgs(rest);
    const id = args.positional[0];
    const target = args.positional[1];
    if (!id || !target) throw new CliError('用法：server add-mod <id> <项目名> [--source modrinth|curseforge] [--channel release|beta|alpha]');
    const source = str(args, 'source') ?? 'modrinth';
    if (source !== 'modrinth' && source !== 'curseforge') throw new CliError('--source 只能是 modrinth 或 curseforge（本地文件请用 server import-mod）');
    const channel = str(args, 'channel');
    if (channel && !['release', 'beta', 'alpha'].includes(channel)) throw new CliError('--channel 只能是 release、beta 或 alpha');
    const input: Partial<Requirement> = { source, project: target, ...(channel ? { channel: channel as Requirement['channel'] } : {}) };
    try {
      const updated = await ctx.addServerMod(id, input, { onProgress: (p) => printer.update(p) });
      printer.finish();
      console.log(`已为服务端「${updated.name}」添加模组（需求 ${updated.mods.length} 个，已安装 ${updated.lockedMods.length} 个文件）：`);
      for (const locked of updated.lockedMods) console.log(`  - ${locked.filename}（${locked.title} ${locked.versionNumber}）`);
    } catch (error) {
      printer.finish();
      throw error;
    }
    return;
  }
  if (sub === 'remove-mod') {
    const args = parseArgs(rest);
    const id = args.positional[0];
    const target = args.positional[1];
    if (!id || target === undefined) throw new CliError('用法：server remove-mod <id> <序号|项目名>');
    const details = await ctx.getServer(id);
    let index = details.mods.findIndex((m) => m.project.toLowerCase() === target.toLowerCase() || m.title?.toLowerCase() === target.toLowerCase());
    if (index < 0 && /^\d+$/.test(target)) {
      const num = Number(target);
      index = num >= 1 && num <= details.mods.length ? num - 1 : -1;
    }
    if (index < 0) throw new CliError(`未找到要移除的服务端模组：${target}（可用 lumen server mods ${id} 查看序号）`);
    try {
      const updated = await ctx.removeServerMod(id, index, { onProgress: (p) => printer.update(p) });
      printer.finish();
      console.log(`已移除服务端模组；当前已安装 ${updated.lockedMods.length} 个文件。`);
    } catch (error) {
      printer.finish();
      throw error;
    }
    return;
  }
  if (sub === 'import-mod') {
    const args = parseArgs(rest, { booleans: ['force'] });
    const id = args.positional[0];
    const file = args.positional[1];
    if (!id || !file) throw new CliError('用法：server import-mod <id> <本地文件> [--force]');
    const filePath = nodePath.resolve(file);
    try {
      const i = await ctx.inspectServerMod(id, filePath);
      console.log(`文件：${i.filename}（${(i.size / 1024).toFixed(1)} KB，sha1=${i.sha1.slice(0, 12)}…）`);
      console.log(`类型：模组 · 识别格式：${i.format}${i.modId ? ` · modId=${i.modId}` : ''}${i.version ? ` · 版本=${i.version}` : ''}`);
      if (i.mcConstraint) console.log(`声明的 Minecraft 版本约束：${i.mcConstraint}`);
      if (i.loaderConstraint) console.log(`声明的加载器版本约束：${i.loaderConstraint}`);
      for (const note of i.notes) console.log(`提示：${note}`);
      if (i.compatible) {
        console.log('版本检查：兼容当前服务端');
      } else {
        console.log('版本检查：不兼容当前服务端');
        for (const reason of i.reasons) console.log(`  - ${reason}`);
        if (!bool(args, 'force')) {
          console.log('未指定 --force，未导入。确认要强制导入请重新运行并加 --force（服务端启动时若确实不匹配将由游戏/加载器报错）。');
          return;
        }
        console.log('已指定 --force：将强制导入（不兼容文件在服务端启动时若确实不匹配会由游戏/加载器报错）。');
      }
      const result = await ctx.importServerMod(id, filePath, { force: bool(args, 'force'), onProgress: (p) => printer.update(p) });
      printer.finish();
      console.log(i.compatible ? '导入成功。' : '已强制导入（不兼容文件）。');
      for (const locked of result.server.lockedMods) console.log(`  - ${locked.filename}（${locked.title} ${locked.versionNumber}）`);
    } catch (error) {
      printer.finish();
      throw error;
    }
    return;
  }
  if (sub === 'import-library-mod') {
    const args = parseArgs(rest, { booleans: ['force'] });
    const id = args.positional[0];
    const ref = args.positional[1];
    if (!id || !ref) throw new CliError('用法：server import-library-mod <id> <资源库哈希> [--force]');
    try {
      const hash = await resolveLibraryHash(ctx, ref, 'mod');
      const i = await ctx.inspectServerLibraryMod(id, hash);
      console.log(`资源库对象：${hash.slice(0, 12)}… → ${i.filename}（${(i.size / 1024).toFixed(1)} KB）`);
      console.log(`类型：模组 · 识别格式：${i.format}${i.modId ? ` · modId=${i.modId}` : ''}${i.version ? ` · 版本=${i.version}` : ''} · 适用侧=${modSideLabel(i.side)}`);
      if (i.mcConstraint) console.log(`声明的 Minecraft 版本约束：${i.mcConstraint}`);
      if (i.loaderConstraint) console.log(`声明的加载器版本约束：${i.loaderConstraint}`);
      for (const note of i.notes) console.log(`提示：${note}`);
      if (i.compatible) {
        console.log('版本检查：兼容当前服务端');
      } else {
        console.log('版本检查：不兼容当前服务端');
        for (const reason of i.reasons) console.log(`  - ${reason}`);
        if (!bool(args, 'force')) {
          console.log('未指定 --force，未导入。确认要强制导入请重新运行并加 --force（服务端启动时若确实不匹配将由游戏/加载器报错）。');
          return;
        }
        console.log('已指定 --force：将强制导入（不兼容文件在服务端启动时若确实不匹配会由游戏/加载器报错）。');
      }
      const result = await ctx.importServerLibraryMod(id, hash, { force: bool(args, 'force'), onProgress: (p) => printer.update(p) });
      printer.finish();
      console.log(i.compatible ? '已从资源库导入。' : '已从资源库强制导入（不兼容文件）。');
      for (const locked of result.server.lockedMods) console.log(`  - ${locked.filename}（${locked.title} ${locked.versionNumber}）`);
    } catch (error) {
      printer.finish();
      throw error;
    }
    return;
  }
  if (sub === 'config') {
    const args = parseArgs(rest);
    const id = args.positional[0];
    if (!id) throw new CliError('用法：server config <id> [--motd 文本] [--port N] [--online-mode true|false] ... [--min-memory MB] [--max-memory MB]');
    const boolOpt = (key: string): boolean | undefined => {
      const value = str(args, key);
      if (value === undefined) return undefined;
      if (['true', '1', 'yes', 'on'].includes(value.toLowerCase())) return true;
      if (['false', '0', 'no', 'off'].includes(value.toLowerCase())) return false;
      throw new CliError(`--${key} 需要 true 或 false，收到：${value}`);
    };
    const properties: Record<string, unknown> = {};
    const setIf = (key: string, prop: string, value: unknown) => {
      if (value !== undefined) properties[prop] = value;
    };
    setIf('motd', 'motd', str(args, 'motd'));
    setIf('port', 'port', intOpt(args, 'port'));
    setIf('online-mode', 'onlineMode', boolOpt('online-mode'));
    setIf('max-players', 'maxPlayers', intOpt(args, 'max-players'));
    setIf('view-distance', 'viewDistance', intOpt(args, 'view-distance'));
    setIf('simulation-distance', 'simulationDistance', intOpt(args, 'simulation-distance'));
    setIf('difficulty', 'difficulty', str(args, 'difficulty'));
    setIf('gamemode', 'gamemode', str(args, 'gamemode'));
    setIf('pvp', 'pvp', boolOpt('pvp'));
    setIf('white-list', 'whiteList', boolOpt('white-list'));
    setIf('enforce-whitelist', 'enforceWhitelist', boolOpt('enforce-whitelist'));
    setIf('allow-flight', 'allowFlight', boolOpt('allow-flight'));
    setIf('enable-command-block', 'enableCommandBlock', boolOpt('enable-command-block'));
    setIf('spawn-protection', 'spawnProtection', intOpt(args, 'spawn-protection'));
    const java: Record<string, unknown> = {};
    const minMemory = intOpt(args, 'min-memory');
    if (minMemory !== undefined) java.minMemoryMb = minMemory;
    const maxMemory = intOpt(args, 'max-memory');
    if (maxMemory !== undefined) java.maxMemoryMb = maxMemory;
    const hasPatch = Object.keys(properties).length > 0 || Object.keys(java).length > 0;
    const printConfig = (d: Awaited<ReturnType<LauncherContext['getServer']>>, includeHint: boolean) => {
      console.log(`服务端「${d.name}」（${d.id}）· ${d.type} ${d.minecraft} · 端口 ${d.properties.port} · EULA ${d.eulaState}`);
      console.log(
        `  server.properties：motd="${d.properties.motd}" · 正版验证 ${d.properties.onlineMode ? '开' : '关'} · 最大人数 ${d.properties.maxPlayers} · 显示距离 ${d.properties.viewDistance} · 模拟距离 ${d.properties.simulationDistance} · 难度 ${d.properties.difficulty} · 模式 ${d.properties.gamemode} · PvP ${d.properties.pvp ? '开' : '关'} · 白名单 ${d.properties.whiteList ? '开' : '关'}（强制 ${d.properties.enforceWhitelist ? '开' : '关'}） · 允许飞行 ${d.properties.allowFlight ? '开' : '关'} · 命令方块 ${d.properties.enableCommandBlock ? '开' : '关'} · 出生点保护 ${d.properties.spawnProtection}`,
      );
      console.log(`  内存（server.json）：-Xms${d.java.minMemoryMb}M -Xmx${d.java.maxMemoryMb}M · 主世界目录 ${d.levelName}`);
      if (includeHint) console.log(`  启动命令：cd "${d.dir}" && ${ctx.servers.launchHint(d)}`);
    };
    if (!hasPatch) {
      printConfig(await ctx.getServer(id), true);
      return;
    }
    const updated = await ctx.updateServerConfig(id, {
      ...(Object.keys(properties).length > 0 ? { properties: properties as never } : {}),
      ...(Object.keys(java).length > 0 ? { java: java as never } : {}),
    });
    console.log(`已保存服务端「${updated.name}」配置：修改已写入 server.properties，内存配置写入 server.json（启动命令使用 -Xms/-Xmx）`);
    printConfig(updated, true);
    return;
  }
  if (sub === 'start') {
    const args = parseArgs(rest);
    const id = args.positional[0];
    if (!id) throw new CliError('用法：server start <id> [--memory MB]');
    const memoryMb = intOpt(args, 'memory');
    let stopping = false;
    const onSigint = () => {
      if (stopping) return;
      stopping = true;
      console.log('\n[server] 正在停止服务端（发送 stop 命令并等待退出）…');
      void ctx.stopServer(id, { timeoutMs: 20_000 }).catch((error) => console.error(`[server] 停止失败：${errorMessage(error)}`));
    };
    process.once('SIGINT', onSigint);
    try {
      const info = await ctx.startServer(id, {
        memoryMb,
        onLog: (line) => console.log(line),
        onState: (state) => {
          if (state.state === 'running') console.log(`[server] 服务端已就绪（端口 ${state.port ?? '?'}，PID ${state.pid ?? '?'}）。按 Ctrl+C 优雅停止。`);
          else if (state.state === 'failed') console.log(`[server] 启动失败：${state.error ?? '未知错误'}`);
          else if (state.state === 'stopping') console.log('[server] 正在停止服务端…');
        },
      });
      console.log(`[server] 已启动服务端「${id}」（PID ${info.pid ?? '?'}，端口 ${info.port ?? '?'}）。日志同时写入：${info.logFile ?? '（未写入文件）'}`);
      const finalInfo = await ctx.waitForServerExit(id);
      if (finalInfo.state === 'failed') {
        console.log(`[server] 服务端异常退出：${finalInfo.error ?? `退出码 ${finalInfo.exitCode ?? '未知'}`}`);
        process.exitCode = 1;
      } else {
        console.log(`[server] 服务端已停止（退出码 ${finalInfo.exitCode ?? 0}）。`);
      }
    } finally {
      process.removeListener('SIGINT', onSigint);
    }
    return;
  }
  if (sub === 'import-profile') {
    const args = parseArgs(rest, { multi: ['force-keep', 'exclude'] });
    const profileId = args.positional[0];
    if (!profileId) throw new CliError('用法：server import-profile <profileId> [--name <名称>] [--force-keep <项目名>]... [--exclude <项目名>]...');
    const rawForce = args.opts['force-keep'];
    const forceKeep = Array.isArray(rawForce) ? rawForce : [];
    const rawExclude = args.opts['exclude'];
    const excludeMods = Array.isArray(rawExclude) ? rawExclude : [];
    try {
      const result = await ctx.importProfileToServer(
        { profileId, name: str(args, 'name'), forceKeep, excludeMods },
        { onProgress: (p) => printer.update(p) },
      );
      printer.finish();
      console.log(`已从配置「${profileId}」导入服务端「${result.server.name}」（${result.server.id}）`);
      console.log(`  类型：${result.server.type} · MC ${result.server.minecraft} · 加载器 ${result.server.loaderVersion ?? '无'} · 端口 ${result.server.port}`);
      console.log(`  保留模组（${result.importedMods.length}）：${result.importedMods.join('、') || '（无）'}`);
      if (result.forcedKeptMods.length > 0) console.log(`  强制保留的仅客户端模组（${result.forcedKeptMods.length}）：${result.forcedKeptMods.join('、')}（启动时若不匹配将报错）`);
      console.log(`  过滤仅客户端模组（${result.skippedClientMods.length}）：${result.skippedClientMods.map((m) => m.title).join('、') || '（无）'}`);
      console.log(`  手动排除模组（${result.excludedMods.length}）：${result.excludedMods.map((m) => m.title).join('、') || '（无）'}`);
      console.log(`  过滤资源包（${result.skippedResourcepacks} 个：服务端不加载客户端资源包）`);
      for (const failed of result.failedMods) {
        console.log(`  警告：模组「${failed.title}」未能导入：${failed.message}${failed.suggestion ? `（建议：${failed.suggestion}）` : ''}`);
      }
      console.log(`  EULA 状态：${result.server.eulaState === 'accepted' ? '已同意' : '未同意（eula=false）'}；启动前需显式同意 EULA，可使用 lumen server accept-eula ${result.server.id} --yes`);
    } catch (error) {
      printer.finish();
      throw error;
    }
    return;
  }
  if (sub === 'accept-eula') {
    const args = parseArgs(rest, { booleans: ['yes'] });
    const id = args.positional[0];
    if (!id) throw new CliError('用法：server accept-eula <id> --yes');
    if (!bool(args, 'yes')) {
      throw new LauncherError('尚未确认 Minecraft EULA', {
        code: 'EULA_CONFIRMATION_REQUIRED',
        suggestion: '请先阅读 https://aka.ms/MinecraftEULA；确认同意后重新运行并携带 --yes。',
      });
    }
    const details = await ctx.acceptServerEula(id, { confirmed: true });
    console.log(`已为用户「${details.name}」写入 eula=true（${details.eulaAcceptedAt}）`);
    console.log(`启动提示：cd "${details.dir}" && ${ctx.servers.launchHint(details)}`);
    return;
  }
  throw new CliError(`未知的 server 子命令：${sub ?? ''}`);
}

function printWorldList(worlds: Awaited<ReturnType<LauncherContext['listWorlds']>>): void {
  if (worlds.length === 0) {
    console.log('（资源库中还没有世界记录；运行 lumen world scan 扫描配置实例与服务端的世界）');
    return;
  }
  console.log(`资源库世界记录（${worlds.length} 个；仅记录路径引用，不复制世界文件）：`);
  for (const w of worlds) {
    const kind = w.sourceKind === 'profile' ? '配置' : '服务端';
    const status = w.available ? '' : ' [不可用/缺少 level.dat]';
    console.log(`  ${w.id}  ${w.name} · ${kind} ${w.sourceLabel} · MC ${w.mcVersion ?? '—'} · 种子 ${w.seed ?? '未知'}${w.manualSeed !== undefined ? '（手动）' : ''}${w.sourceRunning ? ' · 来源运行中' : ''}${status}`);
    console.log(`      路径：${w.resolvedPath ?? w.lastPath ?? '（来源已不存在）'}`);
  }
}

async function cmdWorld(ctx: LauncherContext, argv: string[]): Promise<void> {
  const sub = argv[0] ?? 'list';
  const rest = argv.slice(1);
  const printer = new ProgressPrinter();
  if (sub === 'scan') {
    const result = await ctx.scanWorlds();
    console.log(`已扫描世界目录：发现 ${result.scanned} 个世界（新增记录 ${result.added}，更新 ${result.updated}）。只记录路径引用，未复制世界文件。`);
    printWorldList(result.worlds);
    return;
  }
  if (sub === 'list') {
    printWorldList(await ctx.listWorlds());
    return;
  }
  if (sub === 'remove') {
    const id = rest[0];
    if (!id) throw new CliError('用法：world remove <世界ID>');
    const result = await ctx.removeWorld(id);
    console.log(`已移除世界记录「${result.removed.name}」（${result.removed.id}）；世界文件未被删除。`);
    return;
  }
  if (sub === 'import-profile') {
    const args = parseArgs(rest, { booleans: ['overwrite'] });
    const worldId = args.positional[0];
    const profileId = args.positional[1];
    if (!worldId || !profileId) throw new CliError('用法：world import-profile <世界ID> <profileId> [--name <目标文件夹名>] [--overwrite]');
    try {
      const result = await ctx.importWorldToProfile(worldId, profileId, {
        targetName: str(args, 'name'),
        overwrite: bool(args, 'overwrite'),
        onProgress: (p) => printer.update(p),
      });
      printer.finish();
      console.log(`已复制世界「${result.worldName}」到配置 ${profileId}：${result.targetPath}`);
      console.log(`  文件 ${result.files} 个，${(result.bytes / 1048576).toFixed(1)} MB（资源库只记录路径，世界文件由目标配置发起复制）`);
    } catch (error) {
      printer.finish();
      throw error;
    }
    return;
  }
  if (sub === 'import-server') {
    const args = parseArgs(rest, { booleans: ['overwrite'] });
    const worldId = args.positional[0];
    const serverId = args.positional[1];
    if (!worldId || !serverId) throw new CliError('用法：world import-server <世界ID> <serverId> [--overwrite]');
    try {
      const result = await ctx.importWorldToServer(worldId, serverId, {
        overwrite: bool(args, 'overwrite'),
        onProgress: (p) => printer.update(p),
      });
      printer.finish();
      console.log(`已复制世界「${result.worldName}」到服务端 ${serverId}：${result.targetPath}`);
      console.log(`  文件 ${result.files} 个，${(result.bytes / 1048576).toFixed(1)} MB`);
    } catch (error) {
      printer.finish();
      throw error;
    }
    return;
  }
  if (sub === 'backup') {
    const args = parseArgs(rest, { booleans: ['force-running'] });
    const worldId = args.positional[0];
    if (!worldId) throw new CliError('用法：world backup <世界ID> [--force-running] [--seed <种子>]');
    const allowRunning = bool(args, 'force-running');
    const manualSeed = str(args, 'seed');
    try {
      const backup = await ctx.createWorldBackup(worldId, {
        allowRunning,
        manualSeed,
        onProgress: (p) => printer.update(p),
      });
      printer.finish();
      console.log(`已备份世界「${backup.name}」到资源库：${backup.id}`);
      console.log(`  种子：${backup.seed ?? '未知（无法读取 level.dat 种子）'}${backup.seedManual ? '（手动输入）' : ''}`);
      console.log(`  体积：${(backup.sizeBytes / 1048576).toFixed(2)} MB · 文件 ${backup.files} 个`);
      console.log(`  来源：${backup.sourceKind === 'profile' ? '配置' : '服务端'} ${backup.sourceId}${backup.mcVersion ? ` · MC ${backup.mcVersion}` : ''}${backup.loaderType ? ` · ${backup.loaderType}` : ''}`);
      console.log(`  备份位置：${backup.backupPath}`);
      if (backup.forcedWhileRunning) console.log('  注意：备份时来源正在运行，已按用户确认强制备份；该备份可能包含写入中的不完整数据。');
    } catch (error) {
      printer.finish();
      throw error;
    }
    return;
  }
  if (sub === 'backups') {
    const backups = await ctx.listWorldBackups();
    if (backups.length === 0) {
      console.log('（资源库中还没有世界备份；使用 lumen world backup <世界ID> 创建）');
      return;
    }
    const total = backups.reduce((sum, b) => sum + b.sizeBytes, 0);
    console.log(`资源库世界备份（${backups.length} 个，共 ${(total / 1048576).toFixed(1)} MB）：`);
    for (const b of backups) {
      const src = b.sourceKind === 'profile' ? `配置 ${b.sourceId}` : `服务端 ${b.sourceId}`;
      console.log(`  ${b.id}  ${b.name} · 种子 ${b.seed ?? '未知'}${b.seedManual ? '（手动）' : ''} · ${(b.sizeBytes / 1048576).toFixed(2)} MB / ${b.files} 个文件 · 创建于 ${b.createdAt} · 来源 ${src}${b.forcedWhileRunning ? '（运行中强制备份）' : ''}${b.available ? '' : ' [备份文件缺失]'}`);
      console.log(`      路径：${b.backupPath}`);
    }
    return;
  }
  if (sub === 'restore') {
    const args = parseArgs(rest, { booleans: ['overwrite'] });
    const backupId = args.positional[0];
    const profileId = args.positional[1];
    if (!backupId || !profileId) throw new CliError('用法：world restore <备份ID> <profileId> [--name <目标文件夹名>] [--overwrite]');
    try {
      const result = await ctx.restoreWorldBackupToProfile(backupId, profileId, {
        targetName: str(args, 'name'),
        overwrite: bool(args, 'overwrite'),
        onProgress: (p) => printer.update(p),
      });
      printer.finish();
      console.log(`已从备份恢复世界「${result.worldName}」到配置 ${profileId}：${result.targetPath}（${result.files} 个文件，${(result.bytes / 1048576).toFixed(1)} MB）`);
    } catch (error) {
      printer.finish();
      throw error;
    }
    return;
  }
  if (sub === 'restore-server') {
    const args = parseArgs(rest, { booleans: ['overwrite'] });
    const backupId = args.positional[0];
    const serverId = args.positional[1];
    if (!backupId || !serverId) throw new CliError('用法：world restore-server <备份ID> <serverId> [--overwrite]');
    try {
      const result = await ctx.restoreWorldBackupToServer(backupId, serverId, {
        overwrite: bool(args, 'overwrite'),
        onProgress: (p) => printer.update(p),
      });
      printer.finish();
      console.log(`已从备份恢复世界「${result.worldName}」到服务端 ${serverId}：${result.targetPath}（${result.files} 个文件，${(result.bytes / 1048576).toFixed(1)} MB）`);
    } catch (error) {
      printer.finish();
      throw error;
    }
    return;
  }
  if (sub === 'set-seed') {
    const args = parseArgs(rest, { booleans: ['clear'] });
    const worldId = args.positional[0];
    if (!worldId) throw new CliError('用法：world set-seed <世界ID> <种子> | world set-seed <世界ID> --clear');
    const clear = bool(args, 'clear');
    const seedArg = args.positional[1];
    if (!clear && seedArg === undefined) throw new CliError('用法：world set-seed <世界ID> <种子> | world set-seed <世界ID> --clear');
    const view = await ctx.setWorldManualSeed(worldId, clear ? null : seedArg ?? null);
    if (clear) {
      console.log(`已清除世界「${view.name}」的手动种子，当前生效种子：${view.seed ?? '未知'}`);
    } else {
      console.log(`已为世界「${view.name}」设置手动种子：${view.seed}（手动种子优先于 level.dat 自动读取；备份与列表将使用该种子）`);
    }
    return;
  }
  if (sub === 'delete-backup') {
    const backupId = rest[0];
    if (!backupId) throw new CliError('用法：world delete-backup <备份ID>');
    const result = await ctx.deleteWorldBackup(backupId);
    console.log(`已删除世界备份「${result.removed.name}」（${result.removed.id}）；原始世界不受影响。`);
    return;
  }
  throw new CliError(`未知的 world 子命令：${sub}`);
}

async function main(): Promise<number> {
  const rawArgv = process.argv.slice(2);
  let dataDir = defaultDataDir();
  let mirrorOverride: MirrorId | undefined;
  let jsonOutput = false;
  const remaining: string[] = [];
  for (let i = 0; i < rawArgv.length; i++) {
    const token = rawArgv[i]!;
    if (token === '--data-dir') {
      dataDir = pathResolve(rawArgv[++i] ?? '');
      continue;
    }
    if (token.startsWith('--data-dir=')) {
      dataDir = pathResolve(token.slice('--data-dir='.length));
      continue;
    }
    if (token === '--mirror') {
      const value = rawArgv[++i];
      if (value !== 'official' && value !== 'bmclapi') throw new CliError('--mirror 只能是 official 或 bmclapi');
      mirrorOverride = value;
      continue;
    }
    if (token.startsWith('--mirror=')) {
      const value = token.slice('--mirror='.length);
      if (value !== 'official' && value !== 'bmclapi') throw new CliError('--mirror 只能是 official 或 bmclapi');
      mirrorOverride = value;
      continue;
    }
    if (token === '--json') {
      jsonOutput = true;
      continue;
    }
    if (token === '-h' || token === '--help') {
      console.log(HELP);
      return 0;
    }
    if (token === '-V' || token === '--version') {
      console.log(VERSION);
      return 0;
    }
    remaining.push(token);
  }
  if (remaining.length === 0) {
    console.log(HELP);
    return 0;
  }
  void jsonOutput;
  const logger = createConsoleLogger('[lumen]');
  const ctx = await openContext({ dataDir, mirror: mirrorOverride, logger });
  applyMirrorRuntime(ctx, mirrorOverride);
  const [command, ...rest] = remaining;
  switch (command) {
    case 'versions':
      await cmdVersions(ctx, rest);
      break;
    case 'config':
      await cmdConfig(ctx, rest);
      break;
    case 'profile':
      await cmdProfile(ctx, rest);
      break;
    case 'library':
      await cmdLibrary(ctx, rest);
      break;
    case 'java':
      await cmdJava(ctx, rest);
      break;
    case 'account':
      await cmdAccount(ctx, rest);
      break;
    case 'server':
      await cmdServer(ctx, rest);
      break;
    case 'world':
      await cmdWorld(ctx, rest);
      break;
    case 'info':
      console.log(`Lumen Launcher CLI ${VERSION}`);
      console.log(`数据目录：${ctx.dataDir}`);
      console.log(`平台：${ctx.platform.os} ${ctx.platform.arch}（运行时平台键 ${ctx.platform.runtimePlatformKey}）`);
      console.log(`下载源：${renderMirror(ctx.config.mirror)}（默认 ${DEFAULT_CONFIG.mirror}）`);
      console.log(`实验性共享存储：${ctx.config.experimentalSharedStorage ? '开启' : '关闭'}`);
      break;
    default:
      throw new CliError(`未知命令：${command}\n使用 lumen --help 查看用法。`);
  }
  return 0;
}

function pathResolve(p: string): string {
  if (!p) throw new CliError('--data-dir 需要一个目录参数');
  return nodePath.resolve(p);
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    if (error instanceof CliError) {
      console.error(`错误：${error.message}`);
      process.exitCode = 2;
      return;
    }
    const friendly = toUserFacingError(error);
    console.error(`错误：${friendly.message}`);
    if (friendly.suggestion) console.error(`建议：${friendly.suggestion}`);
    if (process.env.LUMEN_DEBUG && error instanceof Error) console.error(error.stack);
    if (!(error instanceof LauncherError) && !(error instanceof CliError)) console.error(errorMessage(error));
    process.exitCode = 1;
  });
