#!/usr/bin/env node
// 最小示例：用指定 MC 版本 + 加载器创建一个 Profile，自动下载所需资源并启动到主菜单。
// 用法：node scripts/minimal-example.mjs [--mc 26.4.1] [--loader fabric] [--mod sodium]
//        [--id minimal-fabric] [--name "Fabric 26.4.1"] [--data-dir .example-data] [--no-launch] [--dry-run]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const cliPath = path.join(repoRoot, 'packages', 'cli', 'dist', 'cli.mjs');

function parseArgs(argv) {
  const opts = { mc: '26.4.1', loader: 'fabric', mod: 'sodium', dataDir: '.example-data', noLaunch: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--no-launch') opts.noLaunch = true;
    else if (token === '--dry-run') opts.dryRun = true;
    else if (token === '--mc') opts.mc = argv[++i];
    else if (token === '--loader') opts.loader = argv[++i];
    else if (token === '--mod') opts.mod = argv[++i];
    else if (token === '--id') opts.id = argv[++i];
    else if (token === '--name') opts.name = argv[++i];
    else if (token === '--data-dir') opts.dataDir = argv[++i];
    else if (token === '--help' || token === '-h') {
      console.log('用法：node scripts/minimal-example.mjs [--mc 26.4.1] [--loader fabric] [--mod sodium] [--id minimal-fabric] [--name 名称] [--data-dir .example-data] [--no-launch] [--dry-run]');
      process.exit(0);
    } else {
      console.error(`未知参数：${token}`);
      process.exit(2);
    }
  }
  opts.loader = opts.loader === 'vanilla' ? 'vanilla' : 'fabric';
  opts.id = opts.id ?? `${opts.loader}-${opts.mc.replace(/[^A-Za-z0-9]+/g, '-').toLowerCase()}`;
  opts.name = opts.name ?? `${opts.loader === 'fabric' ? 'Fabric ' : '原版 '}${opts.mc}${opts.mod ? ` + ${opts.mod}` : ''}`;
  opts.dataDir = path.resolve(repoRoot, opts.dataDir);
  return opts;
}

const opts = parseArgs(process.argv.slice(2));

if (!fs.existsSync(cliPath)) {
  console.log('[example] 未找到 CLI 产物，正在执行 pnpm build:cli …');
  const build = spawnSync('pnpm', ['build:cli'], { cwd: repoRoot, stdio: 'inherit', shell: true });
  if (build.status !== 0) process.exit(build.status ?? 1);
}

function run(args, { allowFailure = false, quiet = false } = {}) {
  const printable = ['lumen', ...args].join(' ');
  if (!quiet) console.log(`\n$ ${printable}`);
  const result = spawnSync(process.execPath, [cliPath, '--data-dir', opts.dataDir, ...args], {
    cwd: repoRoot,
    stdio: 'inherit',
    env: { ...process.env },
  });
  if (result.status !== 0 && !allowFailure) {
    console.error(`\n[example] 步骤失败（退出码 ${result.status}）：${printable}`);
    process.exit(result.status ?? 1);
  }
  return result;
}

console.log(`[example] 数据目录：${opts.dataDir}`);
console.log(`[example] 目标：Minecraft ${opts.mc} + ${opts.loader}${opts.mod ? ` + ${opts.mod}` : ''}（配置 ID：${opts.id}）`);

// 1. 创建 Profile（若已存在则跳过；创建时会自动解析版本、加载器与模组）
const showExisting = run(['profile', 'show', opts.id], { allowFailure: true, quiet: true });
if (showExisting.status !== 0) {
  run(['profile', 'create', '--name', opts.name, '--mc', opts.mc, '--loader', opts.loader, '--id', opts.id]);
} else {
  console.log(`\n[example] 配置 ${opts.id} 已存在，跳过创建，直接重新解析`);
  run(['profile', 'resolve', opts.id]);
}

// 2. 只指定模组名：由启动器按当前 MC 版本与加载器自动选出匹配的 release 版本（已添加则跳过）
if (opts.mod) {
  const add = run(['profile', 'add-mod', opts.id, opts.mod], { allowFailure: true, quiet: true });
  if (add.status !== 0) {
    console.log(`\n[example] 模组 ${opts.mod} 可能已添加，执行重新解析以确认锁文件`);
    run(['profile', 'resolve', opts.id]);
  }
}

// 3. 安装：下载游戏本体、依赖库、资源与模组入库，并物化实例目录
run(['profile', 'install', opts.id]);

// 4. 启动到主菜单（--dry-run 只打印命令；--no-launch 只准备不启动）
if (opts.noLaunch) {
  console.log('\n[example] 已按 --no-launch 停止在启动之前。可稍后运行：');
  console.log(`  node packages/cli/dist/cli.mjs --data-dir "${opts.dataDir}" profile launch ${opts.id}`);
} else if (opts.dryRun) {
  run(['profile', 'launch', opts.id, '--dry-run']);
} else {
  console.log('\n[example] 即将启动 Minecraft（进入主菜单后关闭游戏窗口即可退出，或按 Ctrl+C 结束启动器等待）…');
  run(['profile', 'launch', opts.id]);
  console.log('\n[example] 游戏已退出。');
}
