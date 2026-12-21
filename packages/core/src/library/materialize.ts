import fsp from 'node:fs/promises';
import path from 'node:path';
import type { LauncherConfig } from '../config/config';
import { errorMessage, LauncherError } from '../errors';
import { silentLogger, type Logger } from '../logger';
import type { Profile, StorageStrategy } from '../profile/schema';

export type EffectiveStrategyId = 'copy' | 'shared';

export interface EffectiveStrategy {
  id: EffectiveStrategyId;
  /** 仅 shared 时有效 */
  method?: 'hardlink' | 'symlink';
}

/**
 * 决定实际生效的物化策略：
 * 实验性共享存储关闭时始终走复制（即使配置里选择了 shared）。
 */
export function resolveEffectiveStrategy(profile: Profile, config: LauncherConfig): EffectiveStrategy {
  if (config.experimentalSharedStorage && profile.storage.strategy === 'shared') {
    return { id: 'shared', method: config.sharedStorageMethod };
  }
  return { id: 'copy' };
}

interface FileIdentity {
  exists: boolean;
  isFile: boolean;
  isSymbolicLink: boolean;
  size: number;
  ino: bigint;
  dev: bigint;
  nlink: bigint;
}

async function statIdentity(filePath: string): Promise<FileIdentity> {
  try {
    const lstat = await fsp.lstat(filePath, { bigint: true });
    if (lstat.isSymbolicLink()) {
      // 符号链接：尝试跟随获取大小
      try {
        const target = await fsp.stat(filePath, { bigint: true });
        return {
          exists: true,
          isFile: target.isFile(),
          isSymbolicLink: true,
          size: Number(target.size),
          ino: target.ino,
          dev: target.dev,
          nlink: target.nlink,
        };
      } catch {
        return { exists: false, isFile: false, isSymbolicLink: true, size: 0, ino: 0n, dev: 0n, nlink: 0n };
      }
    }
    return {
      exists: true,
      isFile: lstat.isFile(),
      isSymbolicLink: false,
      size: Number(lstat.size),
      ino: lstat.ino,
      dev: lstat.dev,
      nlink: lstat.nlink,
    };
  } catch {
    return { exists: false, isFile: false, isSymbolicLink: false, size: 0, ino: 0n, dev: 0n, nlink: 0n };
  }
}

function sameFileObject(a: FileIdentity, b: FileIdentity): boolean {
  if (!a.exists || !b.exists) return false;
  if (a.ino !== 0n && b.ino !== 0n) return a.ino === b.ino && a.dev === b.dev;
  return false;
}

export interface MaterializationStrategy {
  readonly id: string;
  isSatisfied(sourcePath: string, destPath: string): Promise<boolean>;
  materialize(sourcePath: string, destPath: string): Promise<'created' | 'unchanged' | 'replaced'>;
}

async function moveOver(tempPath: string, destPath: string): Promise<void> {
  try {
    await fsp.rename(tempPath, destPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST' || code === 'EPERM' || code === 'EACCES') {
      await fsp.rm(destPath, { force: true });
      await fsp.rename(tempPath, destPath);
    } else {
      throw error;
    }
  }
}

/** 复制：实例目录中保存真实文件副本，与资源库对象互不影响 */
export class CopyStrategy implements MaterializationStrategy {
  readonly id = 'copy';

  async isSatisfied(sourcePath: string, destPath: string): Promise<boolean> {
    const [src, dest] = await Promise.all([statIdentity(sourcePath), statIdentity(destPath)]);
    if (!src.exists || !dest.exists || !dest.isFile || dest.isSymbolicLink) return false;
    if (dest.size !== src.size) return false;
    // 与资源库对象共用同一 inode 说明仍是硬链接，需要替换为真实副本
    if (sameFileObject(src, dest)) return false;
    return true;
  }

  async materialize(sourcePath: string, destPath: string): Promise<'created' | 'unchanged' | 'replaced'> {
    if (await this.isSatisfied(sourcePath, destPath)) return 'unchanged';
    const destExisted = (await statIdentity(destPath)).exists || (await statIdentity(destPath)).isSymbolicLink;
    await fsp.mkdir(path.dirname(destPath), { recursive: true });
    const tempPath = `${destPath}.copy-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      await fsp.copyFile(sourcePath, tempPath);
      await moveOver(tempPath, destPath);
    } catch (error) {
      await fsp.rm(tempPath, { force: true }).catch(() => undefined);
      throw new LauncherError(`复制文件失败：${destPath}（${errorMessage(error)}）`, {
        code: 'MATERIALIZE_COPY_FAILED',
        suggestion: '请检查磁盘剩余空间与文件占用情况（关闭正在运行的游戏或安全软件）后重试。',
        cause: error,
      });
    }
    return destExisted ? 'replaced' : 'created';
  }
}

/** 共享只读对象：硬链接优先，失败时回退符号链接（或按配置直接使用符号链接） */
export class SharedStrategy implements MaterializationStrategy {
  readonly id: string;
  private readonly logger: Logger;

  constructor(
    private readonly method: 'hardlink' | 'symlink',
    logger: Logger = silentLogger,
  ) {
    this.id = `shared-${method}`;
    this.logger = logger;
  }

  async isSatisfied(sourcePath: string, destPath: string): Promise<boolean> {
    const srcAbs = path.resolve(sourcePath);
    const destAbs = path.resolve(destPath);
    const [src, dest] = await Promise.all([statIdentity(srcAbs), statIdentity(destAbs)]);
    if (!src.exists || !dest.exists) return false;
    // 硬链接与符号链接都满足“共享只读对象”的语义（创建时按配置优先尝试，失败则回退另一种）
    if (!dest.isSymbolicLink && sameFileObject(src, dest)) return true;
    try {
      const lstat = await fsp.lstat(destAbs);
      if (!lstat.isSymbolicLink()) return false;
      const linkTarget = await fsp.readlink(destAbs);
      const resolvedTarget = path.resolve(path.dirname(destAbs), linkTarget);
      return this.samePath(resolvedTarget, srcAbs);
    } catch {
      return false;
    }
  }

  private samePath(a: string, b: string): boolean {
    const norm = (p: string) => {
      let value = p;
      // Windows 的 readlink 可能返回 \\?\ 前缀的扩展路径，统一去掉后再比较
      if (value.startsWith('\\\\?\\')) value = value.slice(4);
      if (value.startsWith('\\??\\')) value = value.slice(4);
      value = value.replace(/\\/g, '/');
      const resolved = path.resolve(value);
      return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    };
    return norm(a) === norm(b);
  }

  async materialize(sourcePath: string, destPath: string): Promise<'created' | 'unchanged' | 'replaced'> {
    const srcAbs = path.resolve(sourcePath);
    if (await this.isSatisfied(srcAbs, destPath)) return 'unchanged';
    const previous = await statIdentity(destPath);
    const destExisted = previous.exists || previous.isSymbolicLink;
    await fsp.mkdir(path.dirname(destPath), { recursive: true });
    await fsp.rm(destPath, { force: true }).catch(() => undefined);

    const errors: string[] = [];
    const tryHardlink = async (): Promise<boolean> => {
      try {
        await fsp.link(srcAbs, destPath);
        return true;
      } catch (error) {
        errors.push(`硬链接：${errorMessage(error)}`);
        return false;
      }
    };
    const trySymlink = async (): Promise<boolean> => {
      try {
        await fsp.symlink(srcAbs, destPath, 'file');
        return true;
      } catch (error) {
        errors.push(`符号链接：${errorMessage(error)}`);
        return false;
      }
    };

    let linked = false;
    if (this.method === 'hardlink') {
      linked = await tryHardlink();
      if (!linked) {
        this.logger.warn(`硬链接失败，尝试回退为符号链接：${destPath}`);
        linked = await trySymlink();
      }
    } else {
      linked = await trySymlink();
      if (!linked) {
        this.logger.warn(`符号链接失败，尝试回退为硬链接：${destPath}`);
        linked = await tryHardlink();
      }
    }
    if (!linked) {
      throw new LauncherError(`无法创建共享链接：${destPath}`, {
        code: 'MATERIALIZE_LINK_FAILED',
        suggestion:
          '硬链接要求资源库与实例目录位于同一磁盘分区；Windows 上的符号链接需要开启“开发者模式”或以管理员身份运行。也可以关闭实验性共享存储，改用复制策略。',
        details: { errors },
      });
    }
    return destExisted ? 'replaced' : 'created';
  }
}

export function createStrategy(strategy: EffectiveStrategy, logger: Logger = silentLogger): MaterializationStrategy {
  if (strategy.id === 'shared') return new SharedStrategy(strategy.method ?? 'hardlink', logger);
  return new CopyStrategy();
}

export function describeStorage(profile: Profile, config: LauncherConfig): { requested: StorageStrategy; effective: EffectiveStrategy; note?: string } {
  const effective = resolveEffectiveStrategy(profile, config);
  if (profile.storage.strategy === 'shared' && effective.id === 'copy') {
    return {
      requested: 'shared',
      effective,
      note: '配置请求共享存储，但实验性开关未开启，已按默认策略使用复制。',
    };
  }
  return { requested: profile.storage.strategy, effective };
}
