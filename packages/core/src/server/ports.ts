import net from 'node:net';
import { LauncherError } from '../errors';

export const DEFAULT_SERVER_PORT = 25565;

/** 解析 server.properties 中的 server-port；缺失或非法时回退 25565 */
export function parseServerPort(content: string | null | undefined): number {
  const match = /^\s*server-port\s*=\s*(\d+)\s*$/m.exec(content ?? '');
  if (!match) return DEFAULT_SERVER_PORT;
  const port = Number(match[1]);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_SERVER_PORT;
}

/** 读取 server.properties 中某个键的值（缺失/空返回 fallback） */
export function parseServerProperty(content: string | null | undefined, key: string, fallback: string): string {
  if (!content) return fallback;
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 0) continue;
    if (trimmed.slice(0, eq).trim() !== key) continue;
    const value = trimmed.slice(eq + 1).trim();
    return value || fallback;
  }
  return fallback;
}

/** 把 server.properties 内容中的 server-port 设为指定端口（不存在则追加） */
export function setServerPort(content: string, port: number): string {
  const value = Math.round(port);
  if (/^\s*server-port\s*=\s*\d+\s*$/m.test(content)) {
    return content.replace(/^\s*server-port\s*=\s*\d+\s*$/m, `server-port=${value}`);
  }
  const suffix = content.endsWith('\n') ? '' : '\n';
  return `${content}${suffix}server-port=${value}\n`;
}

/** 尝试在 0.0.0.0 上绑定端口以判断是否空闲（不启动连接） */
export function probePortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    let settled = false;
    const done = (available: boolean) => {
      if (settled) return;
      settled = true;
      resolve(available);
    };
    server.once('error', () => done(false));
    server.once('listening', () => {
      server.close(() => done(true));
    });
    try {
      server.listen({ port, host: '0.0.0.0', exclusive: true });
    } catch {
      done(false);
    }
  });
}

/** 从 25565 起分配第一个既未被已有实例占用、也未被系统占用的端口 */
export async function allocateServerPort(
  usedPorts: Set<number>,
  isAvailable: (port: number) => Promise<boolean> = probePortAvailable,
  start = DEFAULT_SERVER_PORT,
): Promise<number> {
  for (let port = start; port <= 65535; port += 1) {
    if (port < 1) continue;
    if (usedPorts.has(port)) continue;
    if (await isAvailable(port)) return port;
  }
  throw new LauncherError(`无法分配可用的服务端端口（从 ${start} 起 65535 以内均被占用）`, {
    code: 'SERVER_NO_FREE_PORT',
    suggestion: '请关闭占用端口的程序，或在各服务端的 server.properties 中手动调整 server-port 后重试。',
  });
}
