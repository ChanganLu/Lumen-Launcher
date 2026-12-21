import {
  mavenKey,
  parseMavenName,
  type RuledArgument,
  type VersionJson,
  type VersionLibrary,
} from './versionJson';

function dedupeLibraries(libraries: VersionLibrary[]): VersionLibrary[] {
  // 后出现的库（加载器的库）覆盖先出现的同名同分类器库（原版的库）
  const map = new Map<string, VersionLibrary>();
  for (const lib of libraries) {
    const maven = parseMavenName(lib.name);
    const key = maven ? mavenKey(maven) : lib.name;
    map.set(key, lib);
  }
  return [...map.values()];
}

function concatArgs(
  base: (string | RuledArgument)[] | undefined,
  extra: (string | RuledArgument)[] | undefined,
): (string | RuledArgument)[] | undefined {
  if (!base && !extra) return undefined;
  return [...(base ?? []), ...(extra ?? [])];
}

/**
 * 把加载器（如 Fabric）的 profile JSON 合并进原版版本 JSON。
 * 合并结果不再包含 inheritsFrom，可直接用于参数构建与库解析。
 */
export function mergeLoaderProfile(vanilla: VersionJson, loaderProfile: VersionJson | null | undefined): VersionJson {
  if (!loaderProfile) {
    const { inheritsFrom: _ignored, ...rest } = vanilla;
    return { ...rest, libraries: dedupeLibraries(vanilla.libraries ?? []) };
  }
  const merged: VersionJson = {
    ...vanilla,
    id: loaderProfile.id ?? vanilla.id,
    mainClass: loaderProfile.mainClass || vanilla.mainClass,
    libraries: dedupeLibraries([...(vanilla.libraries ?? []), ...(loaderProfile.libraries ?? [])]),
    arguments: {
      game: concatArgs(vanilla.arguments?.game, loaderProfile.arguments?.game),
      jvm: concatArgs(vanilla.arguments?.jvm, loaderProfile.arguments?.jvm),
    },
    releaseTime: loaderProfile.releaseTime ?? vanilla.releaseTime,
    time: loaderProfile.time ?? vanilla.time,
  };
  delete merged.inheritsFrom;
  if (loaderProfile.minecraftArguments && !vanilla.minecraftArguments) {
    merged.minecraftArguments = loaderProfile.minecraftArguments;
  }
  return merged;
}
