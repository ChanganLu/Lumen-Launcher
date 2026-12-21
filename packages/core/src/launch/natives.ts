import fsp from 'node:fs/promises';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { errorMessage, LauncherError } from '../errors';
import { silentLogger, type Logger } from '../logger';
import { safeJoin } from '../platform';

export interface NativeLibInput {
  /** 旧版 natives jar 的绝对路径 */
  absPath: string;
  /** 解压排除前缀（如 META-INF/） */
  extractExclude?: string[];
  label?: string;
}

export interface PrepareNativesOptions {
  nativesDir: string;
  nativeLibs: NativeLibInput[];
  /** 尚未替换占位符的 JVM 参数（用于识别 ${natives_directory}/java 等子目录） */
  jvmArgsTemplate: string[];
  logger?: Logger;
}

export interface PrepareNativesResult {
  nativesDir: string;
  javaNativeDir: string;
  extractedFiles: number;
}

function isExcluded(entryName: string, excludes: string[]): boolean {
  const normalized = entryName.replace(/\\/g, '/');
  for (const raw of excludes) {
    const prefix = raw.replace(/\\/g, '/');
    if (!prefix) continue;
    if (normalized === prefix || normalized.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`) || normalized === prefix.replace(/\/$/, '')) {
      return true;
    }
  }
  return false;
}

/**
 * 根据 JVM 参数里的 -Djava.library.path=${natives_directory}[/sub] 推断出实际存放 natives 的子目录，
 * 并创建参数中引用的其它临时目录（如 lwjgl / jna / netty 的工作目录）。
 */
export function planNativeDirectories(nativesDir: string, jvmArgsTemplate: string[]): string[] {
  const dirs: string[] = [];
  const addSub = (sub: string) => {
    const cleaned = sub.replace(/^[/\\]+/, '');
    if (!cleaned) return;
    try {
      const resolved = safeJoin(nativesDir, cleaned);
      if (!dirs.includes(resolved)) dirs.push(resolved);
    } catch {
      /* 拒绝越界路径 */
    }
  };
  for (const arg of jvmArgsTemplate) {
    const matches = arg.matchAll(/\$\{natives_directory\}([/\\][^;:,\s'"]*)?/g);
    for (const match of matches) {
      if (match[1]) {
        addSub(match[1]);
      }
    }
  }
  return dirs;
}

/**
 * 准备 natives 目录：
 * - 清空并重建 natives 目录；
 * - 现代版本（1.19+）的 natives 以分类器库形式在 classpath 中，由 LWJGL/JNA 自行提取，这里只创建所需子目录；
 * - 旧版版本则把 natives 分类器 jar 解压到 java.library.path 指向的子目录（通常为 natives 本身）。
 */
export async function prepareNatives(options: PrepareNativesOptions): Promise<PrepareNativesResult> {
  const logger = options.logger ?? silentLogger;
  const nativesDir = path.resolve(options.nativesDir);
  await fsp.rm(nativesDir, { recursive: true, force: true });
  await fsp.mkdir(nativesDir, { recursive: true });

  // 推断 java.library.path 指向的子目录
  let libraryPathSubdir: string | null = null;
  for (const arg of options.jvmArgsTemplate) {
    const match = /^-Djava\.library\.path=\$\{natives_directory\}(?:[/\\](.+))?$/.exec(arg);
    if (match) {
      libraryPathSubdir = match[1] ?? '';
      break;
    }
  }
  let javaNativeDir = nativesDir;
  if (libraryPathSubdir) {
    try {
      javaNativeDir = safeJoin(nativesDir, libraryPathSubdir);
    } catch {
      javaNativeDir = nativesDir;
    }
  }
  await fsp.mkdir(javaNativeDir, { recursive: true });

  for (const dir of planNativeDirectories(nativesDir, options.jvmArgsTemplate)) {
    await fsp.mkdir(dir, { recursive: true }).catch(() => undefined);
  }

  let extractedFiles = 0;
  for (const lib of options.nativeLibs) {
    let data: Buffer;
    try {
      data = await fsp.readFile(lib.absPath);
    } catch (error) {
      throw new LauncherError(`解压 natives 失败：找不到文件 ${lib.absPath}（${errorMessage(error)}）`, {
        code: 'NATIVES_MISSING',
        suggestion: '请在配置页重新点击“安装 / 校验”，补全缺失的依赖库后再启动。',
      });
    }
    const excludes = [...(lib.extractExclude ?? []), 'META-INF/'];
    const archive = unzipSync(new Uint8Array(data), {
      filter: (file) => {
        const name = file.name.replace(/\\/g, '/');
        if (name.endsWith('/')) return false;
        if (name.endsWith('.sha1') || name.endsWith('.git')) return false;
        if (isExcluded(name, excludes)) return false;
        return true;
      },
    });
    for (const [entryName, content] of Object.entries(archive)) {
      const dest = safeJoin(javaNativeDir, entryName);
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.writeFile(dest, content);
      extractedFiles++;
    }
    logger.info(`已解压 natives：${lib.label ?? path.basename(lib.absPath)}（${Object.keys(archive).length} 个文件）`);
  }

  return { nativesDir, javaNativeDir, extractedFiles };
}
