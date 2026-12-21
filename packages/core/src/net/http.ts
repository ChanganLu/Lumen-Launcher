import { errorMessage, LauncherError } from '../errors';
import { silentLogger, type Logger } from '../logger';
import { mirrorCandidates, type MirrorId } from './mirror';

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  statusText?: string;
  url?: string;
  headers: { get(name: string): string | null };
  body: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array> | null;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
}

export interface FetchInitLike {
  method?: string;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  body?: string;
}

export type FetchLike = (url: string, init?: FetchInitLike) => Promise<FetchResponseLike>;

export const nodeFetch: FetchLike = (url, init) => {
  return fetch(url, init as RequestInit | undefined) as unknown as Promise<FetchResponseLike>;
};

export const DEFAULT_USER_AGENT = 'LumenLauncher/0.3.0 (Minecraft Java Edition launcher; +https://github.com/lumen-launcher)';

export class HttpStatusError extends Error {
  readonly status: number;
  readonly url: string;

  constructor(status: number, url: string, statusText?: string) {
    super(`HTTP ${status}${statusText ? ` ${statusText}` : ''} for ${url}`);
    this.name = 'HttpStatusError';
    this.status = status;
    this.url = url;
  }
}

export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

export interface HttpClientOptions {
  mirror: MirrorId | (() => MirrorId);
  fetchImpl?: FetchLike;
  userAgent?: string;
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
  logger?: Logger;
}

export interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  retries?: number;
  headers?: Record<string, string>;
  /** 不应用镜像改写（如 Modrinth / Paper 等自有 API） */
  noMirror?: boolean;
}

function abortError(signal: AbortSignal): Error {
  const reason = (signal as { reason?: unknown }).reason;
  if (reason instanceof Error) return reason;
  return new Error('请求已取消');
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError(signal));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('请求已取消'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * 轻量 HTTP 客户端：按配置的镜像选择候选 URL，失败重试并在镜像间回退。
 */
export class HttpClient {
  private options: HttpClientOptions;
  readonly fetchImpl: FetchLike;

  constructor(options: HttpClientOptions) {
    this.options = { timeoutMs: 30_000, retries: 2, retryDelayMs: 700, ...options };
    this.fetchImpl = options.fetchImpl ?? nodeFetch;
  }

  get mirror(): MirrorId {
    return typeof this.options.mirror === 'function' ? this.options.mirror() : this.options.mirror;
  }

  get logger(): Logger {
    return this.options.logger ?? silentLogger;
  }

  get userAgent(): string {
    return this.options.userAgent ?? DEFAULT_USER_AGENT;
  }

  /** 返回按当前镜像偏好排序的候选 URL */
  candidates(url: string, opts?: RequestOptions): string[] {
    if (opts?.noMirror) return [url];
    return mirrorCandidates(url, this.mirror);
  }

  private async requestWithFallback<T>(
    url: string,
    opts: RequestOptions | undefined,
    handle: (response: FetchResponseLike, url: string, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const candidates = this.candidates(url, opts);
    const retries = opts?.retries ?? this.options.retries ?? 2;
    const timeoutMs = opts?.timeoutMs ?? this.options.timeoutMs ?? 30_000;
    const retryDelayMs = this.options.retryDelayMs ?? 700;
    const headers: Record<string, string> = {
      'User-Agent': this.userAgent,
      Accept: '*/*',
      ...opts?.headers,
    };

    let lastError: unknown;
    let lastStatusError: HttpStatusError | undefined;

    for (const candidate of candidates) {
      for (let attempt = 1; attempt <= retries + 1; attempt++) {
        if (opts?.signal?.aborted) throw abortError(opts.signal);
        const controller = new AbortController();
        const onExternalAbort = () => controller.abort(opts?.signal?.reason);
        opts?.signal?.addEventListener('abort', onExternalAbort, { once: true });
        const timer = setTimeout(() => controller.abort(new Error(`请求超时（${timeoutMs} ms）`)), timeoutMs);
        try {
          const response = await this.fetchImpl(candidate, { signal: controller.signal, headers });
          clearTimeout(timer);
          if (!response.ok) {
            const statusError = new HttpStatusError(response.status, candidate, response.statusText);
            if (!isRetryableStatus(response.status)) {
              // 4xx（除 408/425/429）重试没有意义，直接尝试下一个源
              lastError = statusError;
              lastStatusError = statusError;
              break;
            }
            throw statusError;
          }
          return await handle(response, candidate, controller.signal);
        } catch (error) {
          if (opts?.signal?.aborted) throw abortError(opts.signal);
          lastError = error;
          if (error instanceof HttpStatusError) lastStatusError = error;
          const retryable =
            error instanceof HttpStatusError ? isRetryableStatus(error.status) : true;
          this.logger.warn(
            `请求失败（尝试 ${attempt}/${retries + 1}）：${candidate}：${errorMessage(error)}`,
          );
          if (!retryable || attempt >= retries + 1) break;
          try {
            await sleep(retryDelayMs * attempt, opts?.signal);
          } catch (sleepError) {
            throw sleepError;
          }
        } finally {
          clearTimeout(timer);
          opts?.signal?.removeEventListener('abort', onExternalAbort);
        }
      }
      if (candidates.length > 1) {
        this.logger.warn(`改用备用源：${candidates[candidates.indexOf(candidate) + 1] ?? '（无）'}`);
      }
    }

    const displayUrl = candidates[0] ?? url;
    if (lastStatusError && !isRetryableStatus(lastStatusError.status)) {
      throw new LauncherError(`请求失败：HTTP ${lastStatusError.status}（${displayUrl}）`, {
        code: 'HTTP_ERROR',
        suggestion: '请检查该地址是否正确，或稍后重试。',
        cause: lastError,
      });
    }
    throw new LauncherError(`网络请求失败：${displayUrl}（${errorMessage(lastError)}）`, {
      code: 'NETWORK_ERROR',
      suggestion: '请检查网络连接，或在设置中切换下载源（官方源 / BMCLAPI）后重试。',
      cause: lastError,
    });
  }

  async getText(url: string, opts?: RequestOptions): Promise<{ text: string; url: string }> {
    return this.requestWithFallback(url, opts, async (response, finalUrl) => {
      return { text: await response.text(), url: finalUrl };
    });
  }

  async getJson<T>(url: string, opts?: RequestOptions): Promise<T> {
    const { text } = await this.getText(url, {
      ...opts,
      headers: { Accept: 'application/json', ...opts?.headers },
    });
    try {
      return JSON.parse(text) as T;
    } catch (error) {
      throw new LauncherError(`返回内容不是有效的 JSON：${url}`, {
        code: 'INVALID_JSON',
        suggestion: '可能是镜像或网络返回了错误页面，请重试或切换下载源。',
        cause: error,
      });
    }
  }

  async getBuffer(url: string, opts?: RequestOptions): Promise<Buffer> {
    return this.requestWithFallback(url, opts, async (response) => {
      const arrayBuffer = await response.arrayBuffer();
      return Buffer.from(arrayBuffer);
    });
  }

  /**
   * 单次原始请求（不重试、不改写镜像）：返回状态码与解析后的 JSON / 原始文本。
   * 用于 OAuth、Xbox Live、Minecraft 服务等需要读取错误响应体的接口。
   */
  async requestRaw<T = unknown>(
    method: 'GET' | 'POST',
    url: string,
    body?: { kind: 'json'; value: unknown } | { kind: 'form'; value: Record<string, string> },
    opts?: { headers?: Record<string, string>; signal?: AbortSignal; timeoutMs?: number },
  ): Promise<RawHttpResponse<T>> {
    const timeoutMs = opts?.timeoutMs ?? 30_000;
    if (opts?.signal?.aborted) throw new LauncherError('请求已取消', { code: 'CANCELLED' });
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort(opts?.signal?.reason);
    opts?.signal?.addEventListener('abort', onExternalAbort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error(`请求超时（${timeoutMs} ms）`)), timeoutMs);
    const headers: Record<string, string> = {
      'User-Agent': this.userAgent,
      Accept: 'application/json',
      ...opts?.headers,
    };
    let payload: string | undefined;
    if (body?.kind === 'json') {
      headers['Content-Type'] = headers['Content-Type'] ?? 'application/json';
      payload = JSON.stringify(body.value);
    } else if (body?.kind === 'form') {
      headers['Content-Type'] = headers['Content-Type'] ?? 'application/x-www-form-urlencoded';
      payload = new URLSearchParams(body.value).toString();
    }
    try {
      const response = await this.fetchImpl(url, { method, headers, body: payload, signal: controller.signal });
      const text = await response.text();
      let data: T | null = null;
      if (text) {
        try {
          data = JSON.parse(text) as T;
        } catch {
          data = null;
        }
      }
      return { status: response.status, ok: response.ok, data, text, url };
    } catch (error) {
      if (error instanceof LauncherError) throw error;
      if (opts?.signal?.aborted) throw new LauncherError('请求已取消', { code: 'CANCELLED' });
      let host = url;
      try {
        host = new URL(url).host;
      } catch {
        /* keep url */
      }
      throw new LauncherError(`无法连接 ${host}：${errorMessage(error)}`, {
        code: 'NETWORK_ERROR',
        suggestion: '请检查网络连接后重试（部分服务在部分网络环境下可能无法直接访问）。',
        cause: error,
      });
    } finally {
      clearTimeout(timer);
      opts?.signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  async getRaw<T = unknown>(url: string, opts?: { headers?: Record<string, string>; signal?: AbortSignal; timeoutMs?: number }): Promise<RawHttpResponse<T>> {
    return this.requestRaw<T>('GET', url, undefined, opts);
  }
}

export interface RawHttpResponse<T = unknown> {
  status: number;
  ok: boolean;
  data: T | null;
  text: string;
  url: string;
}
