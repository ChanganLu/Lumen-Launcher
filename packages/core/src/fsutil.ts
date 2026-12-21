import fsp from 'node:fs/promises';
import path from 'node:path';
import { errorMessage, LauncherError } from './errors';

export interface CopyDirectoryProgress {
  files: number;
  bytes: number;
  current?: string;
}

export interface CopyDirectoryOptions {
  onProgress?: (progress: CopyDirectoryProgress) => void;
  signal?: AbortSignal;
  /** 返回 true 时跳过该相对路径（posix 风格） */
  skip?: (relPath: string, isDirectory: boolean) => boolean;
}

export interface CopyDirectoryResult {
  files: number;
  bytes: number;
  links: number;
}

/** child 是否位于 parent 之内（或与 parent 相同）；Windows 下大小写不敏感 */
export function isSubPath(parent: string, child: string): boolean {
  const norm = (p: string) => {
    const resolved = path.resolve(p);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const p = norm(parent);
  const c = norm(child);
  return c === p || c.startsWith(p + path.sep);
}

/**
 * 递归复制目录（用于迁移数据目录 / 资源库 / 实例）。符号链接按原目标重建，失败时回退为复制内容。
 * 目标中已存在的同名文件会被覆盖；不删除目标中多余的旧文件。
 */
export async function copyDirectory(srcDir: string, destDir: string, options: CopyDirectoryOptions = {}): Promise<CopyDirectoryResult> {
  const src = path.resolve(srcDir);
  const dest = path.resolve(destDir);
  if (src === dest) return { files: 0, bytes: 0, links: 0 };
  if (isSubPath(src, dest)) {
    throw new LauncherError('不能把目录复制到它自己的子目录中', {
      code: 'COPY_INVALID',
      suggestion: '请选择其它目标目录。',
    });
  }
  try {
    const stat = await fsp.stat(src);
    if (!stat.isDirectory()) return { files: 0, bytes: 0, links: 0 };
  } catch {
    return { files: 0, bytes: 0, links: 0 };
  }

  await fsp.mkdir(dest, { recursive: true });
  const result: CopyDirectoryResult = { files: 0, bytes: 0, links: 0 };
  let lastEmit = 0;
  const emit = (force: boolean, current?: string) => {
    const now = Date.now();
    if (!force && now - lastEmit < 100) return;
    lastEmit = now;
    options.onProgress?.({ files: result.files, bytes: result.bytes, current });
  };
  const assertNotAborted = () => {
    if (options.signal?.aborted) {
      throw new LauncherError('已取消复制', { code: 'CANCELLED', suggestion: '可重新开始。' });
    }
  };

  const walk = async (rel: string): Promise<void> => {
    assertNotAborted();
    const currentSrc = rel ? path.join(src, ...rel.split('/')) : src;
    const currentDest = rel ? path.join(dest, ...rel.split('/')) : dest;
    await fsp.mkdir(currentDest, { recursive: true });
    const entries = await fsp.readdir(currentSrc, { withFileTypes: true });
    for (const entry of entries) {
      assertNotAborted();
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const childSrc = path.join(currentSrc, entry.name);
      const childDest = path.join(currentDest, entry.name);
      let lstat;
      try {
        lstat = await fsp.lstat(childSrc);
      } catch {
        continue;
      }
      const isDirectory = lstat.isDirectory();
      if (options.skip?.(childRel, isDirectory)) continue;
      if (lstat.isSymbolicLink()) {
        try {
          const target = await fsp.readlink(childSrc);
          await fsp.rm(childDest, { force: true }).catch(() => undefined);
          await fsp.symlink(target, childDest, 'file');
          result.links++;
          emit(false, childRel);
        } catch {
          // 无权限或目标无效：尝试按内容复制
          try {
            const real = await fsp.realpath(childSrc);
            const targetStat = await fsp.stat(real);
            if (targetStat.isFile()) {
              await fsp.copyFile(real, childDest);
              result.files++;
              result.bytes += targetStat.size;
              emit(false, childRel);
            }
          } catch {
            /* 损坏的链接：跳过 */
          }
        }
        continue;
      }
      if (isDirectory) {
        await walk(childRel);
        continue;
      }
      if (!lstat.isFile()) continue;
      try {
        await fsp.copyFile(childSrc, childDest);
      } catch (error) {
        throw new LauncherError(`复制文件失败：${childRel}（${errorMessage(error)}）`, {
          code: 'COPY_FAILED',
          suggestion: '请检查磁盘剩余空间与文件占用情况后重试。',
          cause: error,
        });
      }
      result.files++;
      result.bytes += lstat.size;
      emit(false, childRel);
    }
  };

  await walk('');
  emit(true);
  return result;
}
