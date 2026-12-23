import type { ApiResult, LumenBridge, LumenEvent } from '../shared/api';

const bridge: LumenBridge = (window as unknown as { lumen: LumenBridge }).lumen;

export class ApiError extends Error {
  code?: string;
  suggestion?: string;

  constructor(message: string, suggestion?: string, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.suggestion = suggestion;
    this.code = code;
  }
}

export async function call<T = unknown>(method: string, params?: unknown): Promise<T> {
  const response: ApiResult<T> = await bridge.invoke<T>(method, params);
  if (response.ok) return response.result;
  throw new ApiError(response.error.message, response.error.suggestion, response.error.code);
}

export function onEvent(listener: (event: LumenEvent) => void): () => void {
  return bridge.onEvent(listener);
}

export function errorText(error: unknown): { message: string; suggestion?: string } {
  if (error instanceof ApiError) return { message: error.message, suggestion: error.suggestion };
  if (error instanceof Error) return { message: error.message };
  return { message: String(error) };
}

export function newJobId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function formatBytes(bytes: number | undefined | null): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function formatTime(iso: string | undefined | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function shortHash(hash: string | undefined | null, length = 12): string {
  if (!hash) return '—';
  return hash.length > length ? `${hash.slice(0, length)}…` : hash;
}

export function joinPath(...parts: string[]): string {
  return parts
    .map((part, index) => (index === 0 ? part.replace(/[\\/]+$/, '') : part.replace(/^[\\/]+|[\\/]+$/g, '')))
    .filter(Boolean)
    .join('/');
}

export const ISSUE_REASON_LABELS: Record<string, string> = {
  missing: '文件缺失',
  'size-mismatch': '大小不匹配',
  'hash-mismatch': '哈希不匹配',
  'not-materialized': '物化方式与当前策略不一致',
  'extra-file': '多余文件',
};

export const LAUNCH_STATE_LABELS: Record<string, string> = {
  preparing: '准备中',
  resolving: '解析中',
  verifying: '校验中',
  repairing: '修复中',
  downloading: '下载中',
  launching: '启动中',
  running: '运行中',
  exited: '已退出',
  failed: '启动失败',
};

export function loaderTypeLabel(type: string): string {
  switch (type) {
    case 'vanilla':
      return '原版';
    case 'fabric':
      return 'Fabric';
    case 'forge':
      return 'Forge';
    case 'neoforge':
      return 'NeoForge';
    default:
      return type;
  }
}

export const MOD_SIDE_LABELS: Record<string, string> = {
  client: '仅客户端',
  server: '仅服务端',
  both: '客户端 + 服务端',
  unknown: '未知',
};

export function modSideLabel(side: string | undefined | null): string {
  if (!side) return '未知';
  return MOD_SIDE_LABELS[side] ?? side;
}

export function modSideTone(side: string | undefined | null): 'blue' | 'purple' | 'green' | 'default' {
  switch (side) {
    case 'client':
      return 'blue';
    case 'server':
      return 'purple';
    case 'both':
      return 'green';
    default:
      return 'default';
  }
}

export function versionTypeTone(type: string): 'green' | 'amber' | 'red' | 'default' {
  switch (type) {
    case 'release':
      return 'green';
    case 'beta':
      return 'amber';
    case 'alpha':
      return 'red';
    default:
      return 'default';
  }
}
