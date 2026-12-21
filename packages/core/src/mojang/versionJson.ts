import type { Rule } from './rules';

export interface MojangDownloadInfo {
  sha1: string;
  size: number;
  url: string;
}

export interface ArtifactDownload extends MojangDownloadInfo {
  path?: string;
}

export interface RuledArgument {
  rules?: Rule[];
  value: string | string[];
}

export interface VersionArguments {
  game?: (string | RuledArgument)[];
  jvm?: (string | RuledArgument)[];
  'default-user-jvm'?: (string | RuledArgument)[];
}

export interface VersionLibrary {
  name: string;
  url?: string;
  downloads?: {
    artifact?: ArtifactDownload;
    classifiers?: Record<string, ArtifactDownload>;
  };
  /** 旧版（<1.19）natives 映射，如 { "windows": "natives-windows-${arch}" } */
  natives?: Record<string, string>;
  extract?: { exclude?: string[] };
  rules?: Rule[];
  /** Fabric 等加载器的库对象直接在顶层提供哈希与大小 */
  sha1?: string;
  sha256?: string;
  sha512?: string;
  md5?: string;
  size?: number;
  clientreq?: boolean;
  serverreq?: boolean;
}

export interface AssetIndexInfo {
  id: string;
  sha1: string;
  size?: number;
  totalSize?: number;
  url: string;
}

export interface JavaVersionInfo {
  component?: string;
  majorVersion: number;
}

export interface LoggingFileInfo {
  id: string;
  sha1: string;
  size: number;
  url: string;
}

export interface LoggingClientInfo {
  argument: string;
  file: LoggingFileInfo;
  type: string;
}

export interface VersionJson {
  id: string;
  type?: string;
  inheritsFrom?: string;
  mainClass: string;
  arguments?: VersionArguments;
  minecraftArguments?: string;
  libraries: VersionLibrary[];
  downloads?: {
    client?: MojangDownloadInfo;
    server?: MojangDownloadInfo;
    client_mappings?: MojangDownloadInfo;
    server_mappings?: MojangDownloadInfo;
  };
  assetIndex?: AssetIndexInfo;
  assets?: string;
  javaVersion?: JavaVersionInfo;
  logging?: { client?: LoggingClientInfo };
  complianceLevel?: number;
  releaseTime?: string;
  time?: string;
  minimumLauncherVersion?: number;
  jar?: string;
}

export interface AssetIndexObject {
  hash: string;
  size: number;
}

export interface AssetIndex {
  objects: Record<string, AssetIndexObject>;
  virtual?: boolean;
  map_to_resources?: boolean;
}

export interface ParsedMaven {
  group: string;
  artifact: string;
  version: string;
  classifier?: string;
  extension: string;
}

/** 解析 Maven 坐标，如 org.lwjgl:lwjgl:3.4.3-mojang:natives-windows 或 group:artifact:version@zip */
export function parseMavenName(name: string): ParsedMaven | null {
  const parts = name.trim().split(':');
  if (parts.length !== 3 && parts.length !== 4) return null;
  let version = parts[2]!;
  let extension = 'jar';
  const at = version.indexOf('@');
  if (at >= 0) {
    extension = version.slice(at + 1) || 'jar';
    version = version.slice(0, at);
  }
  const [group, artifact] = [parts[0]!, parts[1]!];
  if (!group || !artifact || !version) return null;
  return {
    group,
    artifact,
    version,
    classifier: parts.length === 4 ? parts[3] : undefined,
    extension,
  };
}

/** Maven 坐标对应的仓库相对路径 */
export function mavenRelativePath(maven: ParsedMaven): string {
  const fileName = `${maven.artifact}-${maven.version}${maven.classifier ? `-${maven.classifier}` : ''}.${maven.extension}`;
  return `${maven.group.replace(/\./g, '/')}/${maven.artifact}/${maven.version}/${fileName}`;
}

/** Maven 坐标的库标识键（用于去重：group:artifact:classifier） */
export function mavenKey(maven: ParsedMaven): string {
  return `${maven.group}:${maven.artifact}${maven.classifier ? `:${maven.classifier}` : ''}@${maven.extension}`;
}

export function ensureTrailingSlash(url: string): string {
  return url.endsWith('/') ? url : `${url}/`;
}
