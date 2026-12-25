import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const projectDir = path.resolve(scriptsDir, '..');

// Build renderer/main/preload first
const buildResult = spawnSync(process.execPath, [path.join(scriptsDir, 'build.mjs')], { stdio: 'inherit', cwd: projectDir });
if (buildResult.status !== 0) process.exit(buildResult.status ?? 1);

// 使用本机已安装的 Electron 二进制目录，避免 electron-builder 再下载一份 Electron
let electronDist;
try {
  electronDist = path.dirname(require('electron'));
} catch {
  electronDist = undefined;
}
const builderCli = path.join(path.dirname(require.resolve('electron-builder/package.json')), 'cli.js');
const forwarded = process.argv.slice(2);
const args = [builderCli, ...(electronDist ? [`--config.electronDist=${electronDist}`] : []), ...forwarded];
if (!forwarded.some((a) => a === '--win' || a === '--mac' || a === '--linux')) args.push('--win', 'portable');
const env = { ...process.env };
if (!env.ELECTRON_BUILDER_BINARIES_MIRROR && !env.NPM_CONFIG_ELECTRON_BUILDER_BINARIES_MIRROR) {
  // 默认使用 npmmirror 的 electron-builder 工具镜像（NSIS / winCodeSign 等），避免直连 GitHub 超时
  env.ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/';
}
const result = spawnSync(process.execPath, args, { stdio: 'inherit', cwd: projectDir, env });
process.exit(result.status ?? 1);
