import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { errorMessage, LauncherError } from '../errors';
import { silentLogger, type Logger } from '../logger';
import {
  DEFAULT_USER_AGENT,
  isRetryableStatus,
  nodeFetch,
  sleep,
  type FetchLike,
  type FetchResponseLike,
} from './http';

export type HashAlgo = 'sha1' | 'sha256' | 'sha512' | 'md5';

export interface HashSpec {
  sha1?: string;
  sha256?: string;
  sha512?: string;
  md5?: string;
}

export const HASH_ALGOS: HashAlgo[] = ['sha1', 'sha256', 'sha512', 'md5'];

export function normalizeHash(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const normalized = value.trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(normalized)) return undefined;
  if (![32, 40, 64, 128].includes(normalized.length)) return undefined;
  return normalized;
}

export function collectHashes(spec: HashSpec): Partial<Record<HashAlgo, string>> {
  const result: Partial<Record<HashAlgo, string>> = {};
  for (const algo of HASH_ALGOS) {
    const value = normalizeHash(spec[algo]);
    if (value) result[algo] = value;
  }
  return result;
}

export function hashAlgosOf(spec: HashSpec): HashAlgo[] {
  return HASH_ALGOS.filter((algo) => normalizeHash(spec[algo]) !== undefined);
}

export interface HasherSet {
  update(chunk: Uint8Array): void;
  digest(): Partial<Record<HashAlgo, string>>;
}

export function createHashers(algos: HashAlgo[]): HasherSet {
  const hashes = algos.map((algo) => ({ algo, hash: crypto.createHash(algo) }));
  return {
    update(chunk: Uint8Array) {
      for (const entry of hashes) entry.hash.update(chunk);
    },
    digest() {
      const result: Partial<Record<HashAlgo, string>> = {};
      for (const entry of hashes) result[entry.algo] = entry.hash.digest('hex');
      return result;
    },
  };
}

export function hashBuffer(buffer: Uint8Array, algos: HashAlgo[]): Partial<Record<HashAlgo, string>> {
  const hashers = createHashers(algos);
  hashers.update(buffer);
  return hashers.digest();
}

export async function hashFile(filePath: string, algos: HashAlgo[], signal?: AbortSignal): Promise<Partial<Record<HashAlgo, string>>> {
  const hashers = createHashers(algos);
  const stream = fs.createReadStream(filePath, { highWaterMark: 1024 * 1024 });
  try {
    for await (const chunk of stream) {
      if (signal?.aborted) throw new Error('已取消');
      hashers.update(chunk as Buffer);
    }
  } finally {
    stream.destroy();
  }
  return hashers.digest();
}

export interface HashMismatch {
  algo: HashAlgo;
  expected: string;
  actual?: string;
}

export function compareHashes(actual: Partial<Record<HashAlgo, string>>, expected: Partial<Record<HashAlgo, string>>): HashMismatch[] {
  const mismatches: HashMismatch[] = [];
  for (const algo of HASH_ALGOS) {
    const want = expected[algo];
    if (!want) continue;
    const got = actual[algo];
    if (got !== want) mismatches.push({ algo, expected: want, actual: got });
  }
  return mismatches;
}

export interface DownloadTask extends HashSpec {
  id?: string;
  /** 候选 URL，按优先级排列（已包含镜像回退） */
  urls: string[];
  destPath: string;
  size?: number;
  label?: string;
  headers?: Record<string, string>;
}

export interface DownloadProgressSnapshot {
  done: number;
  total: number;
  bytesDone: number;
  bytesTotal: number;
  downloaded: number;
  skipped: number;
  failed: number;
  current?: string;
}

export interface DownloadAllHooks {
  signal?: AbortSignal;
  onProgress?: (snapshot: DownloadProgressSnapshot) => void;
  onTaskStart?: (task: DownloadTask) => void;
  onTaskDone?: (task: DownloadTask, result: 'downloaded' | 'skipped' | 'failed', error?: unknown) => void;
}

export interface DownloadAllResult {
  downloaded: number;
  skipped: number;
  failed: { task: DownloadTask; error: LauncherError }[];
}

export interface DownloaderOptions {
  fetchImpl?: FetchLike;
  concurrency?: number;
  retriesPerUrl?: number;
  retryDelayMs?: number;
  timeoutMs?: number;
  idleTimeoutMs?: number;
  userAgent?: string;
  logger?: Logger;
}

class AttemptError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable: boolean) {
    super(message);
    this.name = 'AttemptError';
    this.retryable = retryable;
  }
}

async function fileHasExpectedSize(filePath: string, expectedSize: number | undefined): Promise<{ exists: boolean; size: number }> {
  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile()) return { exists: false, size: 0 };
    return { exists: true, size: stat.size };
  } catch {
    return { exists: false, size: 0 };
  }
}

async function moveIntoPlace(tempPath: string, destPath: string): Promise<void> {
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

/**
 * 文件下载器：流式写入临时文件，强制校验哈希与大小，失败重试并回退到备用 URL。
 */
export class Downloader {
  private options: DownloaderOptions;
  private fetchImpl: FetchLike;

  constructor(options: DownloaderOptions = {}) {
    this.options = {
      concurrency: 12,
      retriesPerUrl: 2,
      retryDelayMs: 800,
      timeoutMs: 30_000,
      idleTimeoutMs: 60_000,
      ...options,
    };
    this.fetchImpl = options.fetchImpl ?? nodeFetch;
  }

  get logger(): Logger {
    return this.options.logger ?? silentLogger;
  }

  get userAgent(): string {
    return this.options.userAgent ?? DEFAULT_USER_AGENT;
  }

  async isUpToDate(task: DownloadTask): Promise<boolean> {
    const expected = collectHashes(task);
    const { exists, size } = await fileHasExpectedSize(task.destPath, task.size);
    if (!exists) return false;
    if (task.size !== undefined) {
      if (size !== task.size) return false;
      // 有大小且一致时信任既有文件（写入总是先写临时文件再原子重命名）
      return true;
    }
    const algos = Object.keys(expected) as HashAlgo[];
    if (algos.length === 0) return true;
    const actual = await hashFile(task.destPath, algos);
    return compareHashes(actual, expected).length === 0;
  }

  async downloadOne(
    task: DownloadTask,
    hooks?: { signal?: AbortSignal; onBytes?: (deltaBytes: number) => void },
  ): Promise<'downloaded' | 'skipped'> {
    if (await this.isUpToDate(task)) return 'skipped';

    const expected = collectHashes(task);
    if (Object.keys(expected).length === 0) {
      throw new LauncherError(`拒绝下载未提供哈希的文件：${task.label ?? task.destPath}`, {
        code: 'MISSING_HASH',
        suggestion: '该下载来源缺少校验信息，无法保证文件完整性。',
      });
    }
    if (!task.urls || task.urls.length === 0) {
      throw new LauncherError(`没有可用的下载地址：${task.label ?? task.destPath}`, {
        code: 'NO_DOWNLOAD_URL',
        suggestion: '请稍后重试或切换下载源。',
      });
    }

    const retries = this.options.retriesPerUrl ?? 2;
    const retryDelayMs = this.options.retryDelayMs ?? 800;
    let lastError: unknown;

    for (let urlIndex = 0; urlIndex < task.urls.length; urlIndex++) {
      const url = task.urls[urlIndex]!;
      for (let attempt = 1; attempt <= retries + 1; attempt++) {
        if (hooks?.signal?.aborted) throw new Error('下载已取消');
        try {
          await this.attemptDownload(url, task, expected, hooks);
          return 'downloaded';
        } catch (error) {
          lastError = error;
          const retryable = error instanceof AttemptError ? error.retryable : true;
          this.logger.warn(
            `下载失败（源 ${urlIndex + 1}/${task.urls.length}，第 ${attempt}/${retries + 1} 次）：${task.label ?? path.basename(task.destPath)}：${errorMessage(error)}`,
          );
          if (hooks?.signal?.aborted) throw new Error('下载已取消');
          if (!retryable || attempt >= retries + 1) break;
          await sleep(retryDelayMs * attempt, hooks?.signal);
        }
      }
    }

    const hint =
      task.urls.length > 1
        ? '已重试并尝试备用源仍然失败。请检查网络连接，或在设置中切换下载源（官方源 / BMCLAPI）后重试。'
        : '请检查网络连接后重试。';
    throw new LauncherError(`下载失败：${task.label ?? path.basename(task.destPath)}（${errorMessage(lastError)}）`, {
      code: 'DOWNLOAD_FAILED',
      suggestion: hint,
      details: { destPath: task.destPath, urls: task.urls },
      cause: lastError,
    });
  }

  private async attemptDownload(
    url: string,
    task: DownloadTask,
    expected: Partial<Record<HashAlgo, string>>,
    hooks?: { signal?: AbortSignal; onBytes?: (deltaBytes: number) => void },
  ): Promise<void> {
    const algos = Object.keys(expected) as HashAlgo[];
    const timeoutMs = this.options.timeoutMs ?? 30_000;
    const idleTimeoutMs = this.options.idleTimeoutMs ?? 60_000;
    const controller = new AbortController();
    let timedOut: string | null = null;
    const onExternalAbort = () => controller.abort();
    if (hooks?.signal?.aborted) throw new AttemptError('下载已取消', false);
    hooks?.signal?.addEventListener('abort', onExternalAbort, { once: true });
    let timer = setTimeout(() => {
      timedOut = `等待响应超时（${timeoutMs} ms）`;
      controller.abort();
    }, timeoutMs);

    const tempPath = `${task.destPath}.part-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    let handle: fsp.FileHandle | undefined;
    let bytesWritten = 0;

    try {
      await fsp.mkdir(path.dirname(task.destPath), { recursive: true });
      let response: FetchResponseLike;
      try {
        response = await this.fetchImpl(url, {
          signal: controller.signal,
          headers: { 'User-Agent': this.userAgent, Accept: '*/*', ...task.headers },
        });
      } catch (error) {
        const reason = timedOut ?? errorMessage(error);
        throw new AttemptError(`连接失败：${reason}`, true);
      }
      clearTimeout(timer);
      if (!response.ok) {
        throw new AttemptError(`HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`, isRetryableStatus(response.status));
      }
      if (!response.body) {
        throw new AttemptError('响应没有内容', true);
      }

      const resetIdleTimer = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          timedOut = `下载数据超时（${idleTimeoutMs} ms 无数据）`;
          controller.abort();
        }, idleTimeoutMs);
      };
      resetIdleTimer();

      const hashers = createHashers(algos);
      handle = await fsp.open(tempPath, 'w');
      try {
        for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
          const data = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk as ArrayBufferLike);
          bytesWritten += data.byteLength;
          if (task.size !== undefined && bytesWritten > task.size) {
            throw new AttemptError(`文件大小超出预期（>${task.size} 字节）`, true);
          }
          hashers.update(data);
          await handle.write(data);
          hooks?.onBytes?.(data.byteLength);
          resetIdleTimer();
        }
      } catch (error) {
        if (error instanceof AttemptError) throw error;
        throw new AttemptError(timedOut ?? `读取响应中断：${errorMessage(error)}`, true);
      }
      await handle.close();
      handle = undefined;
      clearTimeout(timer);

      if (task.size !== undefined && bytesWritten !== task.size) {
        throw new AttemptError(`文件大小不匹配（期望 ${task.size}，实际 ${bytesWritten}）`, true);
      }
      const actual = hashers.digest();
      const mismatches = compareHashes(actual, expected);
      if (mismatches.length > 0) {
        const detail = mismatches
          .map((m) => `${m.algo.toUpperCase()} 期望 ${m.expected.slice(0, 12)}… 实际 ${(m.actual ?? '缺失').slice(0, 12)}…`)
          .join('；');
        throw new AttemptError(`哈希校验失败（${detail}）`, true);
      }
      await moveIntoPlace(tempPath, task.destPath);
    } catch (error) {
      clearTimeout(timer);
      if (handle) {
        try {
          await handle.close();
        } catch {
          /* ignore */
        }
      }
      await fsp.rm(tempPath, { force: true }).catch(() => undefined);
      if (error instanceof AttemptError) throw error;
      throw new AttemptError(errorMessage(error), true);
    } finally {
      clearTimeout(timer);
      hooks?.signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  async downloadAll(tasks: DownloadTask[], hooks?: DownloadAllHooks): Promise<DownloadAllResult> {
    const total = tasks.length;
    let index = 0;
    let done = 0;
    let downloaded = 0;
    let skipped = 0;
    let failed = 0;
    let bytesDone = 0;
    const bytesTotal = tasks.reduce((sum, task) => sum + (task.size ?? 0), 0);
    const failures: { task: DownloadTask; error: LauncherError }[] = [];
    const concurrency = Math.max(1, Math.min(this.options.concurrency ?? 12, total || 1));
    let lastEmit = 0;

    const emit = (force: boolean, current?: string) => {
      const now = Date.now();
      if (!force && now - lastEmit < 100) return;
      lastEmit = now;
      hooks?.onProgress?.({
        done,
        total,
        bytesDone: Math.min(bytesDone, bytesTotal > 0 ? Math.max(bytesTotal, bytesDone) : bytesDone),
        bytesTotal,
        downloaded,
        skipped,
        failed,
        current,
      });
    };

    const worker = async () => {
      for (;;) {
        if (hooks?.signal?.aborted) throw new Error('下载已取消');
        const currentIndex = index++;
        if (currentIndex >= total) return;
        const task = tasks[currentIndex]!;
        hooks?.onTaskStart?.(task);
        let taskBytes = 0;
        try {
          const result = await this.downloadOne(task, {
            signal: hooks?.signal,
            onBytes: (delta) => {
              taskBytes += delta;
              bytesDone += delta;
              emit(false, task.label ?? task.id);
            },
          });
          if (result === 'skipped') {
            skipped++;
            bytesDone += task.size ?? 0;
          } else {
            downloaded++;
            // 大小未知的任务按实际下载字节计入
            if (task.size === undefined) bytesDone += taskBytes;
          }
          hooks?.onTaskDone?.(task, result);
        } catch (error) {
          failed++;
          const launcherError =
            error instanceof LauncherError
              ? error
              : new LauncherError(`下载失败：${task.label ?? path.basename(task.destPath)}（${errorMessage(error)}）`, {
                  code: 'DOWNLOAD_FAILED',
                  cause: error,
                });
          failures.push({ task, error: launcherError });
          hooks?.onTaskDone?.(task, 'failed', launcherError);
        }
        done++;
        emit(false, task.label ?? task.id);
      }
    };

    if (total > 0) {
      emit(true);
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      emit(true);
    }
    return { downloaded, skipped, failed: failures };
  }
}
