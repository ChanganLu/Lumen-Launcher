import { build as esbuild } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as viteBuild } from 'vite';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scriptsDir, '..');

console.log('[build] 构建渲染进程（Vite）…');
await viteBuild({ configFile: path.join(root, 'vite.config.ts') });

console.log('[build] 构建主进程与预加载脚本（esbuild）…');
await esbuild({
  entryPoints: [path.join(root, 'src', 'main', 'main.ts')],
  outfile: path.join(root, 'out', 'main.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['electron'],
  sourcemap: false,
  logLevel: 'info',
});
await esbuild({
  entryPoints: [path.join(root, 'src', 'preload', 'preload.ts')],
  outfile: path.join(root, 'out', 'preload.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['electron'],
  sourcemap: false,
  logLevel: 'info',
});
console.log('[build] 完成：out/main.cjs、out/preload.cjs、out/renderer/');
