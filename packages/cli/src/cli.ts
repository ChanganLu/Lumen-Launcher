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
  toUserFacingError,
  type AccentColor,
  type JobProgress,
  type LauncherConfig,
  type LoaderType,
  type MirrorId,
  type Profile,
  type ServerType,
  type ThemeMode,
} from '@lumen/core';

const VERSION = '0.3.0';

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
      java-path / auto-download-java / username / account-type / ms-client-id / theme / accent /
      library-dir / min-memory / max-memory / concurrency）
  profile list
  profile create --name <名称> --mc <版本> [--loader vanilla|fabric] [--loader-version <版本>] [--id <ID>]
  profile show <id>
  profile update <id> [--name] [--mc] [--loader] [--loader-version] [--strategy copy|shared]
                     [--min-memory N] [--max-memory N] [--extra-arg ARG]... [--width W --height H]
                     [--no-resolution] [--java-path <路径>]
                     [--instance-dir <目录> | --reset-instance-dir]
  profile add-mod <id> <项目名> [--kind mod|resourcepack] [--source modrinth|curseforge]
                     [--channel release|beta|alpha] [--version-id <版本ID> --version-number <显示名>]
  profile remove-mod <id> <序号|项目名> [--kind mod|resourcepack]
  profile resolve <id>
  profile install <id> [--force-resolve]
  profile launch <id> [--dry-run] [--no-auto-java]
  library stats [--json]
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
  server versions <paper|purpur|vanilla> [--limit N]
  server builds <paper|purpur> <MC版本>
  server create --name <名称> --type <paper|purpur|vanilla> --mc <版本> [--build <构建号>]
  server list
  server accept-eula <id> --yes
      显式同意 Minecraft EULA 并写入 eula=true（必须携带 --yes 表示你已阅读并同意）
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

async function cmdLibrary(ctx: LauncherContext, argv: string[]): Promise<void> {
  const sub = argv[0];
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
  if (sub === 'versions') {
    const args = parseArgs(rest);
    const type = (args.positional[0] ?? 'paper') as ServerType;
    const limit = intOpt(args, 'limit') ?? 15;
    const versions = await ctx.serverVersions(type);
    console.log(`${type} 支持的版本（前 ${Math.min(limit, versions.length)} / 共 ${versions.length} 个）：`);
    for (const v of versions.slice(0, limit)) console.log(`  ${v}`);
    return;
  }
  if (sub === 'builds') {
    const type = rest[0] as ServerType;
    const mc = rest[1];
    if (!type || !mc) throw new CliError('用法：server builds <paper|purpur> <MC版本>');
    const builds = await ctx.serverBuilds(type, mc);
    for (const b of builds.slice(0, 20)) console.log(`  #${b.build}${b.channel ? ` (${b.channel})` : ''}`);
    return;
  }
  if (sub === 'create') {
    const args = parseArgs(rest);
    const type = requiredStr(args, 'type') as ServerType;
    if (!['paper', 'purpur', 'vanilla'].includes(type)) throw new CliError('--type 只能是 paper、purpur 或 vanilla');
    try {
      const details = await ctx.createServer(
        { name: requiredStr(args, 'name'), type, minecraft: requiredStr(args, 'mc'), build: str(args, 'build') },
        { onProgress: (p) => printer.update(p) },
      );
      printer.finish();
      console.log(`已创建服务端「${details.name}」（${details.id}）`);
      console.log(`  类型：${details.type} · MC ${details.minecraft} · 构建 ${details.build}${details.javaMajor ? ` · 需要 Java ${details.javaMajor}+` : ''}`);
      console.log(`  目录：${details.dir}`);
      console.log(`  Jar：${details.jar.filename}（${details.hashes.algo}=${details.hashes.primary.slice(0, 12)}…）`);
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
      console.log(`${s.id.padEnd(20)} ${s.name} · ${s.type} ${s.minecraft} #${s.build} · EULA: ${s.eulaState} · ${s.dir}`);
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
    console.log(`启动提示：cd "${details.dir}" && ${ctx.servers.launchHint(details, (details.javaMajor ?? 21) >= 25 ? 4096 : 2048)}`);
    return;
  }
  throw new CliError(`未知的 server 子命令：${sub ?? ''}`);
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
