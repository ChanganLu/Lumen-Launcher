import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteJson } from '../library/resourceLibrary';
import { errorMessage, LauncherError } from '../errors';
import { silentLogger, type Logger } from '../logger';
import { normalizeProfile, slugifyProfileId, type Profile } from './schema';

export interface ProfileListResult {
  profiles: Profile[];
  errors: { file: string; message: string }[];
}

export function serializeProfile(profile: Profile): string {
  // 固定字段顺序，保证锁文件人类可读且稳定
  const ordered: Record<string, unknown> = {
    formatVersion: profile.formatVersion,
    id: profile.id,
    name: profile.name,
    side: profile.side,
    minecraft: profile.minecraft,
    loader: profile.loader,
    mods: profile.mods,
    resourcepacks: profile.resourcepacks,
    java: profile.java,
    resolution: profile.resolution ?? null,
    storage: profile.storage,
    instanceDir: profile.instanceDir,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
  if (profile.locked) ordered.locked = profile.locked;
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

/**
 * Profile 锁文件存储：<dataDir>/profiles/<id>.json（人类可读 JSON）。
 */
export class ProfileStore {
  readonly dir: string;

  constructor(
    readonly dataDir: string,
    private readonly logger: Logger = silentLogger,
  ) {
    this.dir = path.join(dataDir, 'profiles');
  }

  profilePath(id: string): string {
    return path.join(this.dir, `${id}.json`);
  }

  async exists(id: string): Promise<boolean> {
    try {
      await fsp.access(this.profilePath(id));
      return true;
    } catch {
      return false;
    }
  }

  async listWithErrors(): Promise<ProfileListResult> {
    let entries: string[] = [];
    try {
      entries = (await fsp.readdir(this.dir)).filter((f) => f.endsWith('.json')).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return { profiles: [], errors: [] };
    }
    const profiles: Profile[] = [];
    const errors: { file: string; message: string }[] = [];
    for (const file of entries) {
      const expectedId = file.replace(/\.json$/, '');
      try {
        const raw = JSON.parse(await fsp.readFile(path.join(this.dir, file), 'utf8'));
        profiles.push(normalizeProfile(raw, { id: expectedId }));
      } catch (error) {
        const message = `配置锁文件 ${file} 解析失败：${errorMessage(error)}`;
        this.logger.warn(message);
        errors.push({ file, message });
      }
    }
    return { profiles, errors };
  }

  async list(): Promise<Profile[]> {
    return (await this.listWithErrors()).profiles;
  }

  async get(id: string): Promise<Profile> {
    const file = this.profilePath(id);
    let text: string;
    try {
      text = await fsp.readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new LauncherError(`找不到配置「${id}」`, {
          code: 'PROFILE_NOT_FOUND',
          suggestion: '请确认配置名称是否正确，或刷新配置列表。',
        });
      }
      throw new LauncherError(`无法读取配置「${id}」：${errorMessage(error)}`, {
        code: 'PROFILE_READ_FAILED',
        suggestion: '请检查数据目录读写权限。',
        cause: error,
      });
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new LauncherError(`配置锁文件不是有效的 JSON：${file}`, {
        code: 'PROFILE_INVALID',
        suggestion: '请修复该文件，或删除后重新创建配置。',
        cause: error,
      });
    }
    return normalizeProfile(raw, { id });
  }

  async save(profile: Profile): Promise<void> {
    await fsp.mkdir(this.dir, { recursive: true });
    const normalized = normalizeProfile(profile, { id: profile.id });
    normalized.updatedAt = new Date().toISOString();
    const file = this.profilePath(profile.id);
    const temp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    await fsp.writeFile(temp, serializeProfile(normalized), 'utf8');
    try {
      await fsp.rename(temp, file);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST' || code === 'EPERM' || code === 'EACCES') {
        await fsp.rm(file, { force: true });
        await fsp.rename(temp, file);
      } else {
        throw error;
      }
    }
  }

  /** 生成唯一 ID（如名称已被占用则追加 -2、-3…） */
  async allocateId(name: string, preferredId?: string): Promise<string> {
    const base = preferredId?.trim() ? preferredId.trim() : slugifyProfileId(name);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(base)) {
      throw new LauncherError(`配置 ID 不合法：${base}`, {
        code: 'PROFILE_INVALID',
        suggestion: 'ID 只能包含字母、数字、点、下划线和连字符，且以字母或数字开头。',
      });
    }
    let candidate = base;
    let counter = 2;
    while (await this.exists(candidate)) {
      candidate = `${base}-${counter++}`;
    }
    return candidate;
  }

  async delete(id: string): Promise<void> {
    try {
      await fsp.rm(this.profilePath(id), { force: true });
    } catch (error) {
      throw new LauncherError(`删除配置「${id}」失败：${errorMessage(error)}`, {
        code: 'PROFILE_DELETE_FAILED',
        suggestion: '请检查该配置文件是否被其他程序占用。',
        cause: error,
      });
    }
  }
}

export { atomicWriteJson };
