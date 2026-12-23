import { LauncherError } from '../errors';
import { silentLogger, type Logger } from '../logger';
import { archBitsToken, type PlatformInfo } from '../platform';
import { evaluateRules, type RuleEnvironment } from './rules';
import {
  ensureTrailingSlash,
  mavenKey,
  mavenRelativePath,
  parseMavenName,
  type MojangDownloadInfo,
  type VersionLibrary,
} from './versionJson';
import { OFFICIAL_URLS } from '../net/mirror';

export interface ResolvedLibraryFile {
  /** Maven 坐标 */
  name: string;
  /** 相对 libraries 目录的路径（使用 / 分隔） */
  path: string;
  url: string;
  sha1?: string;
  sha256?: string;
  sha512?: string;
  md5?: string;
  size?: number;
  source: 'minecraft' | 'loader';
  /** 旧版 natives jar：需要解压到 natives 目录 */
  isNativeExtract?: boolean;
  extractExclude?: string[];
  /** 没有远程下载地址、由加载器安装器在本地生成的库（如 Forge 的 client 分类器 jar） */
  localArtifact?: boolean;
}

export interface LibraryResolution {
  classpath: ResolvedLibraryFile[];
  natives: ResolvedLibraryFile[];
  warnings: string[];
}

function fromDownloadInfo(name: string, path: string, info: MojangDownloadInfo): ResolvedLibraryFile {
  return { name, path, url: info.url, sha1: info.sha1, size: info.size, source: 'minecraft' };
}

/**
 * 按当前平台与 rules 解析版本 JSON 的 libraries。
 * - 现代格式（1.19+）：natives 以 `:natives-windows` 等分类器库的形式直接进入 classpath（由 LWJGL/JNA 等自行加载）；
 * - 旧版格式（带 natives 映射与 downloads.classifiers）：提取对应分类器到 natives 目录解压。
 */
export function resolveLibraries(
  libraries: VersionLibrary[],
  env: RuleEnvironment,
  platform: PlatformInfo,
  source: 'minecraft' | 'loader',
  logger: Logger = silentLogger,
): LibraryResolution {
  const classpathMap = new Map<string, ResolvedLibraryFile>();
  const natives: ResolvedLibraryFile[] = [];
  const warnings: string[] = [];

  for (const lib of libraries) {
    if (lib.rules && !evaluateRules(lib.rules, env)) continue;
    const maven = parseMavenName(lib.name);
    if (!maven) {
      warnings.push(`无法解析库坐标，已跳过：${lib.name}`);
      continue;
    }
    const key = mavenKey(maven);

    const pushClasspath = (entry: ResolvedLibraryFile) => {
      const prior = classpathMap.get(key);
      if (prior && prior.name !== entry.name) {
        logger.info(`库去重：${prior.name} -> ${entry.name}`);
      }
      classpathMap.set(key, entry);
    };

    if (lib.natives && lib.downloads?.classifiers) {
      // 旧版 natives 结构
      const artifact = lib.downloads.artifact;
      if (artifact && artifact.url) {
        pushClasspath({
          ...fromDownloadInfo(lib.name, artifact.path ?? mavenRelativePath(maven), artifact),
          source,
        });
      }
      const descriptor = lib.natives[platform.os];
      if (descriptor) {
        const classifier = descriptor.replace('${arch}', archBitsToken(platform.arch));
        const info = lib.downloads.classifiers[classifier];
        if (info && info.url) {
          const nativeMaven = { ...maven, classifier };
          natives.push({
            ...fromDownloadInfo(lib.name, info.path ?? mavenRelativePath(nativeMaven), info),
            source,
            isNativeExtract: true,
            extractExclude: lib.extract?.exclude,
          });
        } else {
          warnings.push(`未找到 ${lib.name} 的 natives 分类器：${classifier}`);
        }
      }
      continue;
    }

    // 现代格式或普通库
    const artifact = lib.downloads?.artifact;
    if (artifact) {
      if (!artifact.url) {
        if (artifact.sha1) {
          // 加载器安装器在本地生成的库（如 Forge client 分类器 jar）：保留条目与哈希，由解析器从安装器输出目录入库
          pushClasspath({ ...fromDownloadInfo(lib.name, artifact.path ?? mavenRelativePath(maven), artifact), url: '', source, localArtifact: true });
          continue;
        }
        warnings.push(`库 ${lib.name} 没有下载地址且缺少哈希，已跳过`);
        continue;
      }
      pushClasspath({ ...fromDownloadInfo(lib.name, artifact.path ?? mavenRelativePath(maven), artifact), source });
      continue;
    }

    const hashes = [lib.sha1, lib.sha256, lib.sha512, lib.md5].filter(Boolean);
    if (hashes.length === 0) {
      throw new LauncherError(`依赖库缺少校验哈希，无法安全下载：${lib.name}`, {
        code: 'MISSING_HASH',
        suggestion: '该版本 JSON 中的库定义不完整；请确认游戏版本与加载器版本受支持，或更换版本后重试。',
      });
    }
    const path = mavenRelativePath(maven);
    const base = ensureTrailingSlash(lib.url ?? OFFICIAL_URLS.librariesBase);
    pushClasspath({
      name: lib.name,
      path,
      url: `${base}${path}`,
      sha1: lib.sha1?.toLowerCase(),
      sha256: lib.sha256?.toLowerCase(),
      sha512: lib.sha512?.toLowerCase(),
      md5: lib.md5?.toLowerCase(),
      size: lib.size,
      source,
    });
  }

  return { classpath: [...classpathMap.values()], natives, warnings };
}
