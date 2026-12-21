import os from 'node:os';
import path from 'node:path';

export type OsName = 'windows' | 'osx' | 'linux';
export type Arch = 'x64' | 'x86' | 'arm64';

export interface PlatformInfo {
  /** 规则/镜像中使用的系统名（Mojang 约定） */
  os: OsName;
  arch: Arch;
  /** 操作系统版本字符串，用于 rules.os.version 的正则匹配 */
  osVersion: string;
  bits: 32 | 64;
  /** Mojang Java 运行时清单中的平台键，如 windows-x64 */
  runtimePlatformKey: string;
  /** 运行新版本（1.19+）现代 natives 布局时为 true（仅用于诊断） */
  pathSeparator: string;
  javaExecutableName: string;
}

export function normalizeArch(nodeArch: string): Arch {
  switch (nodeArch) {
    case 'x64':
    case 'x86_64':
    case 'amd64':
      return 'x64';
    case 'ia32':
    case 'x86':
    case 'i386':
      return 'x86';
    case 'arm64':
    case 'aarch64':
      return 'arm64';
    default:
      return 'x64';
  }
}

export function normalizeOs(nodePlatform: string): OsName {
  switch (nodePlatform) {
    case 'win32':
      return 'windows';
    case 'darwin':
      return 'osx';
    default:
      return 'linux';
  }
}

export function runtimePlatformKey(os: OsName, arch: Arch): string {
  if (os === 'windows') return arch === 'arm64' ? 'windows-arm64' : arch === 'x86' ? 'windows-x86' : 'windows-x64';
  if (os === 'osx') return arch === 'arm64' ? 'mac-os-arm64' : 'mac-os';
  return arch === 'x86' ? 'linux-i386' : 'linux';
}

export function detectPlatform(overrides?: Partial<Pick<PlatformInfo, 'os' | 'arch' | 'osVersion'>>): PlatformInfo {
  const osName = overrides?.os ?? normalizeOs(process.platform);
  const arch = overrides?.arch ?? normalizeArch(process.arch);
  return {
    os: osName,
    arch,
    osVersion: overrides?.osVersion ?? os.release(),
    bits: arch === 'x86' ? 32 : 64,
    runtimePlatformKey: runtimePlatformKey(osName, arch),
    pathSeparator: osName === 'windows' ? ';' : ':',
    javaExecutableName: osName === 'windows' ? 'java.exe' : 'java',
  };
}

/** 32 位 x86 架构在旧版 natives 分类器中的占位符 ${arch} 取值为 32，其余为 64 */
export function archBitsToken(arch: Arch): '32' | '64' {
  return arch === 'x86' ? '32' : '64';
}

/** 规范化相对子路径，防止 zip 解压路径穿越 */
export function safeJoin(root: string, relative: string): string {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, relative);
  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Path escapes root directory: ${relative}`);
  }
  return resolved;
}
