import fsp from 'node:fs/promises';
import path from 'node:path';
import type { LauncherConfig } from '../config/config';
import { errorMessage, LauncherError } from '../errors';
import { silentLogger, type Logger } from '../logger';
import type { Downloader, DownloadTask, HashAlgo, HashSpec } from '../net/downloader';
import { collectHashes, hashFile, normalizeHash } from '../net/downloader';
import { OFFICIAL_URLS } from '../net/mirror';
import type { MojangService } from '../mojang/mojangService';
import type { ProfileResolver } from '../profile/resolver';
import type { ProfileStore } from '../profile/profileStore';
import type { AssetIndex } from '../mojang/versionJson';
import type { LockedModFile, Profile, ProfileLock } from '../profile/schema';
import { atomicWriteJson, primaryHash, type ObjectKind, type ResourceLibrary } from './resourceLibrary';
import { createStrategy, resolveEffectiveStrategy, type EffectiveStrategy } from './materialize';
import { recomputeUsage, type UsageComputation } from './usage';
import { algoForHash } from './resourceLibrary';

export type InstallPhase = 'resolve' | 'game' | 'libraries' | 'assets' | 'mods' | 'materialize' | 'verify' | 'repair' | 'done';

export interface JobProgress {
  jobId?: string;
  phase: InstallPhase | string;
  label: string;
  done?: number;
  total?: number;
  bytesDone?: number;
  bytesTotal?: number;
}

export interface JobHooks {
  jobId?: string;
  signal?: AbortSignal;
  onProgress?: (progress: JobProgress) => void;
}

export type ExpectedKind = 'client' | 'library' | 'asset' | 'asset_index' | 'log_config' | 'mod' | 'resourcepack';

export interface ExpectedFile {
  relPath: string;
  hash: string;
  size?: number;
  kind: ExpectedKind;
  label: string;
  hashSpec: HashSpec;
  url: string;
  source?: string;
  /** 模组元数据（写入资源库索引用于展示与筛选） */
  side?: LockedModFile['side'];
  modId?: string;
  version?: string;
  format?: string;
}

export interface InstanceLayout {
  root: string;
  librariesDir: string;
  assetsDir: string;
  versionsDir: string;
  modsDir: string;
  resourcepacksDir: string;
  nativesDir: string;
  logsDir: string;
  lumenDir: string;
  markerFile: string;
  verifyCacheFile: string;
}

export function instanceLayoutAt(rootDir: string): InstanceLayout {
  const root = path.resolve(rootDir);
  const lumenDir = path.join(root, '.lumen');
  return {
    root,
    librariesDir: path.join(root, 'libraries'),
    assetsDir: path.join(root, 'assets'),
    versionsDir: path.join(root, 'versions'),
    modsDir: path.join(root, 'mods'),
    resourcepacksDir: path.join(root, 'resourcepacks'),
    nativesDir: path.join(root, 'natives'),
    logsDir: path.join(root, 'logs'),
    lumenDir,
    markerFile: path.join(lumenDir, 'materialization.json'),
    verifyCacheFile: path.join(lumenDir, 'verify-cache.json'),
  };
}

export function instanceLayout(dataDir: string, profileId: string, instanceDir?: string): InstanceLayout {
  const root = instanceDir ? path.resolve(instanceDir) : path.join(dataDir, 'instances', profileId);
  return instanceLayoutAt(root);
}

export interface InstallReport {
  profileId: string;
  strategy: string;
  effectiveStrategy: EffectiveStrategy;
  downloaded: number;
  skipped: number;
  materialized: number;
  unchanged: number;
  removed: number;
  totalFiles: number;
  durationMs: number;
}

export interface ValidationIssue {
  path: string;
  reason: 'missing' | 'size-mismatch' | 'hash-mismatch' | 'not-materialized' | 'extra-file';
  kind?: ExpectedKind | 'mod';
  expectedHash?: string;
  actualHash?: string;
}

export interface ValidationReport {
  ok: boolean;
  checked: number;
  hashed: number;
  issues: ValidationIssue[];
  strategy: string;
}

interface EnsureSpec {
  hashSpec: HashSpec;
  size?: number;
  kind: ObjectKind;
  name: string;
  url: string;
  source?: string;
  side?: LockedModFile['side'];
  modId?: string;
  version?: string;
  format?: string;
}

interface VerifyEntry {
  size: number;
  mtimeMs: number;
  hash: string;
}

interface VerifyCache {
  formatVersion: 1;
  entries: Record<string, VerifyEntry>;
}

export interface InstallerOptions {
  dataDir: string;
  library: ResourceLibrary;
  mojang: MojangService;
  resolver: ProfileResolver;
  store: ProfileStore;
  getDownloader: () => Downloader;
  config: () => LauncherConfig;
  /** 当前镜像下的候选 URL */
  resolveUrls: (url: string) => string[];
  logger?: Logger;
}

async function mapPool<T, R>(items: T[], concurrency: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const run = async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await worker(items[index]!, index);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, () => run()));
  return results;
}

function resolveInInstance(root: string, relPath: string): string {
  return path.join(root, ...relPath.split('/'));
}

function specFromLibrary(lib: { sha1?: string; sha256?: string; sha512?: string; md5?: string; size?: number }): HashSpec {
  const spec: HashSpec = {};
  const sha1 = normalizeHash(lib.sha1);
  const sha256 = normalizeHash(lib.sha256);
  const sha512 = normalizeHash(lib.sha512);
  const md5 = normalizeHash(lib.md5);
  if (sha1) spec.sha1 = sha1;
  if (sha256) spec.sha256 = sha256;
  if (sha512) spec.sha512 = sha512;
  if (md5) spec.md5 = md5;
  return spec;
}

function modSpec(mod: LockedModFile): HashSpec {
  const spec: HashSpec = {};
  const sha1 = normalizeHash(mod.sha1);
  const sha512 = normalizeHash(mod.sha512);
  const md5 = normalizeHash(mod.md5);
  if (sha1) spec.sha1 = sha1;
  if (sha512) spec.sha512 = sha512;
  if (md5) spec.md5 = md5;
  return spec;
}

/**
 * 根据锁文件生成实例目录中应有的完整文件清单（含游戏本体、全部依赖库、资源对象、模组与资源包）。
 */
export function buildExpectedFiles(profile: Profile, assetIndex: AssetIndex): ExpectedFile[] {
  const lock = profile.locked;
  if (!lock) {
    throw new LauncherError(`配置「${profile.name}」尚未解析，无法生成文件清单`, {
      code: 'PROFILE_NOT_RESOLVED',
      suggestion: '请先解析配置（解析版本与模组）后再安装或启动。',
    });
  }
  const map = new Map<string, ExpectedFile>();
  const put = (file: ExpectedFile) => {
    if (!map.has(file.relPath)) map.set(file.relPath, file);
  };

  const mc = lock.minecraft.version;
  put({
    relPath: `versions/${mc}/${mc}.jar`,
    hash: lock.minecraft.client.sha1,
    size: lock.minecraft.client.size,
    kind: 'client',
    label: `Minecraft ${mc} 客户端`,
    hashSpec: { sha1: lock.minecraft.client.sha1 },
    url: lock.minecraft.client.url,
    source: 'mojang',
  });

  for (const lib of [...lock.libraries, ...lock.natives]) {
    const spec = specFromLibrary(lib);
    const primary = primaryHash(spec);
    if (!primary) continue;
    put({
      relPath: `libraries/${lib.path}`,
      hash: primary.hash,
      size: lib.size,
      kind: 'library',
      label: lib.name,
      hashSpec: spec,
      url: lib.url,
      source: lib.source,
    });
  }

  if (lock.logging) {
    put({
      relPath: 'log4j2.xml',
      hash: lock.logging.sha1.toLowerCase(),
      size: lock.logging.size,
      kind: 'log_config',
      label: `日志配置 ${lock.logging.name}`,
      hashSpec: { sha1: lock.logging.sha1.toLowerCase() },
      url: lock.logging.url,
      source: 'mojang',
    });
  }

  put({
    relPath: `assets/indexes/${lock.minecraft.assetIndex.id}.json`,
    hash: lock.minecraft.assetIndex.sha1,
    kind: 'asset_index',
    label: `资源索引 ${lock.minecraft.assetIndex.id}`,
    hashSpec: { sha1: lock.minecraft.assetIndex.sha1 },
    url: lock.minecraft.assetIndex.url,
    source: 'mojang',
  });

  for (const [name, obj] of Object.entries(assetIndex.objects ?? {})) {
    const hash = obj.hash.toLowerCase();
    put({
      relPath: `assets/objects/${hash.slice(0, 2)}/${hash}`,
      hash,
      size: obj.size,
      kind: 'asset',
      label: name,
      hashSpec: { sha1: hash },
      url: `${OFFICIAL_URLS.assetsBase}/${hash.slice(0, 2)}/${hash}`,
      source: 'mojang',
    });
  }

  for (const mod of lock.mods) {
    const spec = modSpec(mod);
    const primary = primaryHash(spec);
    if (!primary) continue;
    put({
      relPath: `mods/${mod.filename}`,
      hash: primary.hash,
      size: mod.size,
      kind: 'mod',
      label: mod.title,
      hashSpec: spec,
      url: mod.url,
      source: mod.source,
      side: mod.side ?? mod.local?.side,
      modId: mod.local?.modId,
      version: mod.versionNumber,
      format: mod.local?.format,
    });
  }
  for (const pack of lock.resourcepacks) {
    const spec = modSpec(pack);
    const primary = primaryHash(spec);
    if (!primary) continue;
    put({
      relPath: `resourcepacks/${pack.filename}`,
      hash: primary.hash,
      size: pack.size,
      kind: 'resourcepack',
      label: pack.title,
      hashSpec: spec,
      url: pack.url,
      source: pack.source,
      version: pack.versionNumber,
      format: pack.local?.format,
    });
  }
  return [...map.values()];
}

/**
 * 安装器：确保资源库对象完备、把对象物化到实例目录（复制或实验性共享），并在启动前做轻量校验与缺失补全。
 */
export class Installer {
  private readonly dataDir: string;
  private readonly library: ResourceLibrary;
  private readonly mojang: MojangService;
  private readonly resolver: ProfileResolver;
  private readonly store: ProfileStore;
  private readonly getDownloader: () => Downloader;
  private readonly config: () => LauncherConfig;
  private readonly resolveUrls: (url: string) => string[];
  private readonly logger: Logger;

  constructor(options: InstallerOptions) {
    this.dataDir = options.dataDir;
    this.library = options.library;
    this.mojang = options.mojang;
    this.resolver = options.resolver;
    this.store = options.store;
    this.getDownloader = options.getDownloader;
    this.config = options.config;
    this.resolveUrls = options.resolveUrls;
    this.logger = options.logger ?? silentLogger;
  }

  /** 实例目录布局：若 Profile 指定了 instanceDir 则使用该目录，否则使用 <dataDir>/instances/<id> */
  layout(profile: Pick<Profile, 'id' | 'instanceDir'>): InstanceLayout {
    const root = profile.instanceDir ? path.resolve(profile.instanceDir) : path.join(this.dataDir, 'instances', profile.id);
    return instanceLayoutAt(root);
  }

  /** 解析 Profile（重新计算锁文件）并保存 */
  async resolveProfile(profileId: string, hooks?: JobHooks): Promise<Profile> {
    hooks?.onProgress?.({ jobId: hooks?.jobId, phase: 'resolve', label: '解析游戏版本、加载器与模组版本…' });
    const profile = await this.store.get(profileId);
    const onProgress = hooks?.onProgress;
    const lock = await this.resolver.resolve(profile, {
      signal: hooks?.signal,
      onProgress: onProgress
        ? (p) =>
            onProgress({
              jobId: hooks?.jobId,
              phase: p.phase,
              label: p.label,
              done: p.done,
              total: p.total,
              bytesDone: p.bytesDone,
              bytesTotal: p.bytesTotal,
            })
        : undefined,
    });
    profile.locked = lock;
    await this.store.save(profile);
    await this.updateUsage();
    return this.store.get(profileId);
  }

  /** 重新扫描 Profile 计算资源使用计数（仅展示用） */
  async updateUsage(): Promise<UsageComputation> {
    const { profiles } = await this.store.listWithErrors();
    const computation = await recomputeUsage(profiles, this.library, true);
    await this.library.saveIndex();
    return computation;
  }

  private async loadAssetIndex(lock: ProfileLock, assetIndexSha1: string): Promise<AssetIndex> {
    try {
      const buffer = await this.library.readObjectBuffer(assetIndexSha1);
      const parsed = JSON.parse(buffer.toString('utf8')) as AssetIndex;
      if (parsed && typeof parsed.objects === 'object' && parsed.objects) return parsed;
    } catch {
      /* 资源库中缺失，重新获取 */
    }
    const info = lock.minecraft.assetIndex;
    const result = await this.mojang.getAssetIndex({ id: info.id, sha1: info.sha1, url: info.url, totalSize: info.totalSize });
    return result.index;
  }

  private async readVerifyCache(layout: InstanceLayout): Promise<VerifyCache> {
    try {
      const raw = JSON.parse(await fsp.readFile(layout.verifyCacheFile, 'utf8')) as VerifyCache;
      if (raw && typeof raw.entries === 'object' && raw.entries) return { formatVersion: 1, entries: raw.entries };
    } catch {
      /* ignore */
    }
    return { formatVersion: 1, entries: {} };
  }

  private async writeVerifyCache(layout: InstanceLayout, cache: VerifyCache): Promise<void> {
    await atomicWriteJson(layout.verifyCacheFile, cache);
  }

  /**
   * 批量确保资源库对象存在：缺失的下载并校验哈希，已存在的跳过。
   * 返回下载/跳过数量。
   */
  private async ensureBatch(
    phase: InstallPhase,
    label: string,
    specs: EnsureSpec[],
    hooks?: JobHooks,
  ): Promise<{ downloaded: number; skipped: number }> {
    if (specs.length === 0) return { downloaded: 0, skipped: 0 };
    const downloader = this.getDownloader();
    const tasks: { task: DownloadTask; spec: EnsureSpec; hash: string; algo: HashAlgo }[] = [];
    let skipped = 0;
    let bytesTotal = 0;
    let skipBytes = 0;

    for (const spec of specs) {
      const primary = primaryHash(spec.hashSpec);
      if (!primary) {
        throw new LauncherError(`资源缺少校验哈希，无法下载：${spec.name}`, {
          code: 'MISSING_HASH',
          suggestion: '请重新解析该配置；如果问题持续出现，请更换游戏版本、加载器或模组版本。',
        });
      }
      const existing = await this.library.statObject(primary.hash);
      if (spec.size !== undefined) bytesTotal += spec.size;
      if (existing.exists && (spec.size === undefined || existing.size === spec.size)) {
        skipped++;
        if (spec.size !== undefined) skipBytes += spec.size;
        continue;
      }
      if (!spec.url) {
        // 没有远程下载地址的对象（本地导入文件、加载器生成的库）：资源库对象缺失时无法自动补下
        if (spec.kind === 'mod' || spec.kind === 'resourcepack') {
          throw new LauncherError(`本地导入文件的资源库对象缺失：${spec.name}`, {
            code: 'LOCAL_FILE_MISSING',
            suggestion: '请移除该条目后重新导入本地文件（资源库对象不会自动清理，可能已被手动删除）。',
          });
        }
        throw new LauncherError(`加载器生成的依赖库在资源库中缺失：${spec.name}`, {
          code: 'LOADER_LIBRARY_MISSING',
          suggestion: '请点击“重新解析”以重新运行加载器安装器补全依赖库；若仍失败请查看 logs/launcher.log。',
        });
      }
      const hashes = collectHashes(spec.hashSpec);
      const task: DownloadTask = {
        id: spec.kind,
        urls: this.resolveUrls(spec.url),
        destPath: this.library.objectPath(primary.hash),
        sha1: hashes.sha1,
        sha256: hashes.sha256,
        sha512: hashes.sha512,
        md5: hashes.md5,
        size: spec.size,
        label: spec.name,
      };
      tasks.push({ task, spec, hash: primary.hash, algo: primary.algo });
    }

    const total = specs.length;
    let downloaded = 0;
    if (tasks.length > 0) {
      hooks?.onProgress?.({
        jobId: hooks.jobId,
        phase,
        label,
        done: skipped,
        total,
        bytesDone: skipBytes,
        bytesTotal,
      });
      const result = await downloader.downloadAll(
        tasks.map((t) => t.task),
        {
          signal: hooks?.signal,
          onProgress: (snapshot) => {
            hooks?.onProgress?.({
              jobId: hooks.jobId,
              phase,
              label,
              done: skipped + snapshot.done,
              total,
              bytesDone: skipBytes + snapshot.bytesDone,
              bytesTotal,
            });
          },
        },
      );
      downloaded = result.downloaded;
      if (result.failed.length > 0) {
        const first = result.failed[0]!;
        hooks?.onProgress?.({
          jobId: hooks.jobId,
          phase,
          label: `${label} 失败：${first.task.label ?? ''}`,
          done: skipped + result.downloaded + result.failed.length,
          total,
          bytesDone: skipBytes + result.downloaded,
          bytesTotal,
        });
        throw new LauncherError(
          `${label}失败（${result.failed.length} 个文件）：${first.error.message}`,
          {
            code: first.error.code,
            suggestion: first.error.suggestion,
            details: {
              failedCount: result.failed.length,
              failedFiles: result.failed.slice(0, 8).map((f) => f.task.label ?? f.task.destPath),
            },
            cause: first.error,
          },
        );
      }
    }

    // 登记资源库索引元数据（仅元数据，不删除任何对象）
    for (const spec of specs) {
      const primary = primaryHash(spec.hashSpec);
      if (!primary) continue;
      const stat = await this.library.statObject(primary.hash);
      await this.library.registerObject({
        hash: primary.hash,
        algo: primary.algo,
        size: stat.size || spec.size || 0,
        kind: spec.kind,
        name: spec.name,
        source: spec.source,
        url: spec.url,
        verified: true,
        side: spec.side,
        modId: spec.modId,
        version: spec.version,
        format: spec.format,
      });
    }
    return { downloaded, skipped };
  }

  private ensureSpecForFile(file: ExpectedFile): EnsureSpec {
    const kindMap: Record<ExpectedKind, ObjectKind> = {
      client: 'client',
      library: file.source === 'loader' ? 'loader_library' : 'library',
      asset: 'asset',
      asset_index: 'asset_index',
      log_config: 'log_config',
      mod: 'mod',
      resourcepack: 'resourcepack',
    };
    return {
      hashSpec: file.hashSpec,
      size: file.size,
      kind: kindMap[file.kind],
      name: file.label,
      url: file.url,
      source: file.source,
      side: file.side,
      modId: file.modId,
      version: file.version,
      format: file.format,
    };
  }

  private phaseForFile(file: ExpectedFile): InstallPhase {
    switch (file.kind) {
      case 'client':
      case 'log_config':
      case 'asset_index':
        return 'game';
      case 'library':
        return 'libraries';
      case 'asset':
        return 'assets';
      case 'mod':
      case 'resourcepack':
        return 'mods';
    }
  }

  private phaseLabel(phase: InstallPhase): string {
    switch (phase) {
      case 'game':
        return '下载游戏本体';
      case 'libraries':
        return '下载依赖库';
      case 'assets':
        return '下载游戏资源';
      case 'mods':
        return '下载模组与资源包';
      case 'materialize':
        return '写入实例目录';
      case 'verify':
        return '校验实例完整性';
      case 'repair':
        return '补全缺失或损坏的文件';
      case 'resolve':
        return '解析配置';
      default:
        return '完成';
    }
  }

  /** 完整安装：解析（如需）→ 下载入库 → 物化到实例目录 → 更新计数 */
  async installProfile(profileId: string, options?: { forceResolve?: boolean } & JobHooks): Promise<InstallReport> {
    const started = Date.now();
    let profile = await this.store.get(profileId);
    if (!profile.locked || options?.forceResolve) {
      profile = await this.resolveProfile(profileId, options);
    }
    const lock = profile.locked!;
    const assetIndex = await this.loadAssetIndex(lock, lock.minecraft.assetIndex.sha1);
    const expected = buildExpectedFiles(profile, assetIndex);

    // 分阶段下载入库
    const phases: InstallPhase[] = ['game', 'libraries', 'assets', 'mods'];
    let downloaded = 0;
    let skipped = 0;
    for (const phase of phases) {
      const files = expected.filter((f) => this.phaseForFile(f) === phase);
      const result = await this.ensureBatch(phase, this.phaseLabel(phase), files.map((f) => this.ensureSpecForFile(f)), options);
      downloaded += result.downloaded;
      skipped += result.skipped;
    }

    // 物化
    const strategy = createStrategy(resolveEffectiveStrategy(profile, this.config()), this.logger);
    const layout = this.layout(profile);
    await fsp.mkdir(layout.root, { recursive: true });
    let materialized = 0;
    let unchanged = 0;
    let progressCount = 0;
    let lastEmit = 0;
    const materializeOne = async (file: ExpectedFile): Promise<void> => {
      const dest = resolveInInstance(layout.root, file.relPath);
      const src = this.library.objectPath(file.hash);
      const result = await strategy.materialize(src, dest);
      if (result === 'unchanged') unchanged++;
      else materialized++;
      progressCount++;
      const now = Date.now();
      if (now - lastEmit > 80 || progressCount === expected.length) {
        lastEmit = now;
        options?.onProgress?.({
          jobId: options.jobId,
          phase: 'materialize',
          label: strategy.id === 'copy' ? '写入实例目录（复制）' : `写入实例目录（共享只读：${strategy.id === 'shared-symlink' ? '符号链接' : '硬链接'}）`,
          done: progressCount,
          total: expected.length,
        });
      }
    };
    await mapPool(expected, strategy.id === 'copy' ? 6 : 12, materializeOne);

    // 清理不再属于该 Profile 的模组/资源包文件
    let removed = 0;
    const cleanupDir = async (dir: string, desired: Set<string>): Promise<void> => {
      const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isFile() && !entry.isSymbolicLink()) continue;
        if (!desired.has(entry.name)) {
          await fsp.rm(path.join(dir, entry.name), { force: true }).catch(() => undefined);
          removed++;
          this.logger.info(`已移除实例中过期的文件：${path.join(path.basename(dir), entry.name)}`);
        }
      }
    };
    await cleanupDir(layout.modsDir, new Set(lock.mods.map((m) => m.filename)));
    await cleanupDir(layout.resourcepacksDir, new Set(lock.resourcepacks.map((m) => m.filename)));

    // 写入物化标记并预填校验缓存（对象均经过哈希校验）
    await atomicWriteJson(layout.markerFile, {
      formatVersion: 1,
      profileId: profile.id,
      strategy: strategy.id,
      effectiveStrategy: resolveEffectiveStrategy(profile, this.config()),
      lockedAt: lock.resolvedAt,
      materializedAt: new Date().toISOString(),
      fileCount: expected.length,
    });
    const cache: VerifyCache = { formatVersion: 1, entries: {} };
    await mapPool(expected, 24, async (file) => {
      try {
        const stat = await fsp.stat(resolveInInstance(layout.root, file.relPath));
        cache.entries[file.relPath] = { size: stat.size, mtimeMs: stat.mtimeMs, hash: file.hash };
      } catch {
        /* 校验阶段会发现 */
      }
    });
    await this.writeVerifyCache(layout, cache);

    await this.updateUsage();

    const report: InstallReport = {
      profileId: profile.id,
      strategy: strategy.id,
      effectiveStrategy: resolveEffectiveStrategy(profile, this.config()),
      downloaded,
      skipped,
      materialized,
      unchanged,
      removed,
      totalFiles: expected.length,
      durationMs: Date.now() - started,
    };
    options?.onProgress?.({
      jobId: options.jobId,
      phase: 'done',
      label: `安装完成：下载 ${downloaded} 个文件，复用 ${skipped} 个，物化 ${materialized} 个，移除过期 ${removed} 个`,
      done: 1,
      total: 1,
    });
    return report;
  }

  /**
   * 轻量校验实例：关键文件存在、大小匹配、哈希匹配、物化方式与当前策略一致。
   * 哈希校验使用 stat 缓存，未修改的文件不会重复读取。
   */
  async validateInstance(profile: Profile, hooks?: JobHooks): Promise<ValidationReport> {
    const lock = profile.locked;
    if (!lock) {
      throw new LauncherError(`配置「${profile.name}」尚未解析`, {
        code: 'PROFILE_NOT_RESOLVED',
        suggestion: '请先解析配置。',
      });
    }
    const assetIndex = await this.loadAssetIndex(lock, lock.minecraft.assetIndex.sha1);
    const expected = buildExpectedFiles(profile, assetIndex);
    const layout = this.layout(profile);
    const effective = resolveEffectiveStrategy(profile, this.config());
    const strategy = createStrategy(effective, this.logger);
    const cache = await this.readVerifyCache(layout);
    const issues: ValidationIssue[] = [];
    let hashed = 0;
    let cacheDirty = false;

    let processed = 0;
    let lastEmit = 0;
    await mapPool(expected, 24, async (file) => {
      const dest = resolveInInstance(layout.root, file.relPath);
      const src = this.library.objectPath(file.hash);
      let stat: { size: number; mtimeMs: number } | null = null;
      try {
        const s = await fsp.stat(dest);
        if (s.isFile()) stat = { size: s.size, mtimeMs: s.mtimeMs };
      } catch {
        stat = null;
      }
      processed++;
      const now = Date.now();
      if (now - lastEmit > 100 || processed === expected.length) {
        lastEmit = now;
        hooks?.onProgress?.({ jobId: hooks.jobId, phase: 'verify', label: '校验实例完整性', done: processed, total: expected.length });
      }
      if (!stat) {
        issues.push({ path: file.relPath, reason: 'missing', kind: file.kind, expectedHash: file.hash });
        return;
      }
      if (file.size !== undefined && stat.size !== file.size) {
        issues.push({ path: file.relPath, reason: 'size-mismatch', kind: file.kind, expectedHash: file.hash });
        return;
      }
      if (!(await strategy.isSatisfied(src, dest))) {
        issues.push({ path: file.relPath, reason: 'not-materialized', kind: file.kind, expectedHash: file.hash });
        return;
      }
      const cached = cache.entries[file.relPath];
      if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs && cached.hash === file.hash) {
        return;
      }
      hashed++;
      const algo = algoForHash(file.hash);
      try {
        const actual = await hashFile(dest, [algo]);
        if (actual[algo] !== file.hash) {
          issues.push({ path: file.relPath, reason: 'hash-mismatch', kind: file.kind, expectedHash: file.hash, actualHash: actual[algo] });
          return;
        }
        cache.entries[file.relPath] = { size: stat.size, mtimeMs: stat.mtimeMs, hash: file.hash };
        cacheDirty = true;
      } catch (error) {
        issues.push({ path: file.relPath, reason: 'missing', kind: file.kind, expectedHash: file.hash });
        this.logger.warn(`读取实例文件失败：${file.relPath}：${errorMessage(error)}`);
      }
    });

    // 检查实例模组/资源包目录中多余的文件（例如手动放入或旧版本残留）
    const desiredMods = new Set(lock.mods.map((m) => m.filename));
    const desiredPacks = new Set(lock.resourcepacks.map((p) => p.filename));
    for (const [dir, desired, kind] of [
      [layout.modsDir, desiredMods, 'mod'],
      [layout.resourcepacksDir, desiredPacks, 'resourcepack'],
    ] as const) {
      const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (entry.isFile() || entry.isSymbolicLink()) {
          if (!desired.has(entry.name)) {
            issues.push({ path: `${path.basename(dir)}/${entry.name}`, reason: 'extra-file', kind });
          }
        }
      }
    }

    if (cacheDirty) await this.writeVerifyCache(layout, cache);
    return { ok: issues.length === 0, checked: expected.length, hashed, issues, strategy: strategy.id };
  }

  /**
   * 启动前调用：解析（如需）→ 校验 → 缺失/损坏则补下并重新物化。
   */
  async ensureInstance(profileId: string, hooks?: JobHooks): Promise<{ profile: Profile; validation: ValidationReport; repaired: number }> {
    let profile = await this.store.get(profileId);
    if (!profile.locked) {
      profile = await this.resolveProfile(profileId, hooks);
    }
    const first = await this.validateInstance(profile, hooks);
    if (first.ok) return { profile, validation: first, repaired: 0 };

    hooks?.onProgress?.({
      jobId: hooks.jobId,
      phase: 'repair',
      label: `发现 ${first.issues.length} 个缺失或损坏的文件，正在补全…`,
    });

    const lock = profile.locked!;
    const assetIndex = await this.loadAssetIndex(lock, lock.minecraft.assetIndex.sha1);
    const expected = buildExpectedFiles(profile, assetIndex);
    const expectedByPath = new Map(expected.map((f) => [f.relPath, f]));
    const layout = this.layout(profile);

    const brokenFiles: ExpectedFile[] = [];
    for (const issue of first.issues) {
      const file = expectedByPath.get(issue.path);
      if (file && !brokenFiles.includes(file)) brokenFiles.push(file);
    }

    // 1. 校验并修复资源库对象（损坏的对象删除后重新下载覆盖）
    const toRefetch: ExpectedFile[] = [];
    for (const file of brokenFiles) {
      const stat = await this.library.statObject(file.hash);
      let valid = stat.exists && (file.size === undefined || stat.size === file.size);
      if (valid && stat.exists) valid = await this.library.verifyObject(file.hash);
      if (!valid) {
        if (stat.exists) {
          this.logger.warn(`资源库对象损坏，重新下载：${file.hash}`);
          await fsp.rm(this.library.objectPath(file.hash), { force: true }).catch(() => undefined);
        }
        toRefetch.push(file);
      }
    }
    if (toRefetch.length > 0) {
      const byPhase = new Map<InstallPhase, ExpectedFile[]>();
      for (const file of toRefetch) {
        const phase = this.phaseForFile(file);
        const list = byPhase.get(phase) ?? [];
        list.push(file);
        byPhase.set(phase, list);
      }
      for (const [phase, files] of byPhase) {
        await this.ensureBatch(phase, this.phaseLabel(phase), files.map((f) => this.ensureSpecForFile(f)), hooks);
      }
    }

    // 2. 按当前策略重新物化损坏的文件
    const strategy = createStrategy(resolveEffectiveStrategy(profile, this.config()), this.logger);
    let processed = 0;
    let lastEmit = 0;
    await mapPool(brokenFiles, 8, async (file) => {
      const dest = resolveInInstance(layout.root, file.relPath);
      // 先移除损坏的实例文件，确保即使大小/类型碰巧一致也会被重新写入
      await fsp.rm(dest, { force: true }).catch(() => undefined);
      await strategy.materialize(this.library.objectPath(file.hash), dest);
      processed++;
      const now = Date.now();
      if (now - lastEmit > 80 || processed === brokenFiles.length) {
        lastEmit = now;
        hooks?.onProgress?.({
          jobId: hooks.jobId,
          phase: 'repair',
          label: '重新物化缺失或损坏的文件',
          done: processed,
          total: brokenFiles.length,
        });
      }
    });

    // 3. 移除多余文件
    for (const issue of first.issues) {
      if (issue.reason !== 'extra-file') continue;
      const dest = resolveInInstance(layout.root, issue.path);
      await fsp.rm(dest, { force: true }).catch(() => undefined);
    }

    // 4. 清除已修复文件的校验缓存并重新校验
    const cache = await this.readVerifyCache(layout);
    for (const file of brokenFiles) delete cache.entries[file.relPath];
    await this.writeVerifyCache(layout, cache);

    const second = await this.validateInstance(profile, hooks);
    if (!second.ok) {
      const sample = second.issues.slice(0, 5).map((i) => `${i.path}（${describeIssue(i.reason)}）`).join('；');
      throw new LauncherError(`实例修复后仍有 ${second.issues.length} 个文件异常：${sample}`, {
        code: 'REPAIR_FAILED',
        suggestion: '请关闭占用这些文件的程序（安全软件或正在运行的游戏），或删除实例目录后重新安装配置。',
      });
    }
    await this.updateUsage();
    return { profile, validation: second, repaired: first.issues.length };
  }
}

export function describeIssue(reason: ValidationIssue['reason']): string {
  switch (reason) {
    case 'missing':
      return '文件缺失';
    case 'size-mismatch':
      return '大小不匹配';
    case 'hash-mismatch':
      return '哈希不匹配';
    case 'not-materialized':
      return '物化方式与当前存储策略不一致';
    case 'extra-file':
      return '实例中存在多余文件';
    default:
      return reason;
  }
}
