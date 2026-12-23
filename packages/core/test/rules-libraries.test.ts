import { describe, expect, it } from 'vitest';
import {
  archMatchesRule,
  createRuleEnvironment,
  detectPlatform,
  evaluateRules,
  mergeLoaderProfile,
  mirrorCandidates,
  parseMavenName,
  resolveLibraries,
  toBmclapiUrl,
  type RuleEnvironment,
  type VersionJson,
  type VersionLibrary,
} from '../src/index';

function env(overrides: Partial<RuleEnvironment> = {}): RuleEnvironment {
  return {
    os: 'windows',
    osVersion: '10.0.19045',
    arch: 'x64',
    features: {},
    ...overrides,
  };
}

describe('rules 规则匹配', () => {
  it('没有规则时默认允许', () => {
    expect(evaluateRules(undefined, env())).toBe(true);
    expect(evaluateRules([], env())).toBe(true);
  });

  it('按操作系统名称过滤', () => {
    const rules = [{ action: 'allow' as const, os: { name: 'osx' } }];
    expect(evaluateRules(rules, env({ os: 'osx' }))).toBe(true);
    expect(evaluateRules(rules, env({ os: 'windows' }))).toBe(false);
    expect(evaluateRules(rules, env({ os: 'linux' }))).toBe(false);
  });

  it('支持 allow + disallow 组合与 os.version 正则', () => {
    const rules = [
      { action: 'allow' as const, os: { name: 'osx', version: '^1[0-5]\\..*' } },
      { action: 'disallow' as const, os: { name: 'osx', version: '^10\\.0\\..*' } },
    ];
    expect(evaluateRules(rules, env({ os: 'osx', osVersion: '14.5.0' }))).toBe(true);
    expect(evaluateRules(rules, env({ os: 'osx', osVersion: '10.0.19045' }))).toBe(false);
  });

  it('arch 匹配 x86 / x64 / arm64', () => {
    expect(archMatchesRule('x86', 'x86')).toBe(true);
    expect(archMatchesRule('x86', 'x64')).toBe(false);
    expect(archMatchesRule('x86_64', 'x64')).toBe(true);
    expect(archMatchesRule('arm64', 'arm64')).toBe(true);
    expect(archMatchesRule('aarch64', 'arm64')).toBe(true);
    const x86Rule = [{ action: 'allow' as const, os: { name: 'windows', arch: 'x86' } }];
    expect(evaluateRules(x86Rule, env({ arch: 'x64' }))).toBe(false);
    expect(evaluateRules(x86Rule, env({ arch: 'x86' }))).toBe(true);
  });

  it('features 仅在显式开启时匹配', () => {
    const demoRule = [{ action: 'allow' as const, features: { is_demo_user: true } }];
    expect(evaluateRules(demoRule, env())).toBe(false);
    expect(evaluateRules(demoRule, env({ features: { is_demo_user: true } }))).toBe(true);
    const resolutionRule = [{ action: 'allow' as const, features: { has_custom_resolution: true } }];
    expect(evaluateRules(resolutionRule, env({ features: { has_custom_resolution: true } }))).toBe(true);
  });
});

describe('Maven 坐标与依赖库解析', () => {
  const platform = detectPlatform({ os: 'windows', arch: 'x64', osVersion: '10.0.19045' });

  it('解析 Maven 名称（含分类器与扩展名）', () => {
    expect(parseMavenName('org.lwjgl:lwjgl:3.4.3-mojang:natives-windows')).toMatchObject({
      group: 'org.lwjgl',
      artifact: 'lwjgl',
      version: '3.4.3-mojang',
      classifier: 'natives-windows',
      extension: 'jar',
    });
    expect(parseMavenName('net.sf.jopt-simple:jopt-simple:5.0.4')).toMatchObject({ classifier: undefined, extension: 'jar' });
    expect(parseMavenName('a:b:1.0@zip')).toMatchObject({ version: '1.0', extension: 'zip' });
    expect(parseMavenName('invalid')).toBeNull();
  });

  it('现代格式：分类器 natives 库进入 classpath，按 rules 过滤其他平台', () => {
    const libs: VersionLibrary[] = [
      {
        name: 'com.example:plain:1.0',
        downloads: { artifact: { path: 'com/example/plain/1.0/plain-1.0.jar', sha1: 'a'.repeat(40), size: 10, url: 'https://libraries.minecraft.net/com/example/plain/1.0/plain-1.0.jar' } },
      },
      {
        name: 'org.lwjgl:lwjgl:3.4.3:natives-windows',
        downloads: { artifact: { path: 'org/lwjgl/lwjgl/3.4.3/lwjgl-3.4.3-natives-windows.jar', sha1: 'b'.repeat(40), size: 20, url: 'https://libraries.minecraft.net/x.jar' } },
        rules: [{ action: 'allow', os: { name: 'windows' } }],
      },
      {
        name: 'org.lwjgl:lwjgl:3.4.3:natives-macos',
        downloads: { artifact: { path: 'org/lwjgl/lwjgl/3.4.3/lwjgl-3.4.3-natives-macos.jar', sha1: 'c'.repeat(40), size: 20, url: 'https://libraries.minecraft.net/y.jar' } },
        rules: [{ action: 'allow', os: { name: 'osx' } }],
      },
    ];
    const res = resolveLibraries(libs, createRuleEnvironment(platform), platform, 'minecraft');
    expect(res.classpath.map((l) => l.name)).toEqual(['com.example:plain:1.0', 'org.lwjgl:lwjgl:3.4.3:natives-windows']);
    expect(res.natives).toHaveLength(0);
  });

  it('旧版格式：按 natives 映射与 ${arch} 选择分类器并标记需要解压', () => {
    const libs: VersionLibrary[] = [
      {
        name: 'org.lwjgl.lwjgl:lwjgl-platform:2.9.4',
        downloads: {
          artifact: { path: 'org/lwjgl/lwjgl/lwjgl-platform/2.9.4/lwjgl-platform-2.9.4.jar', sha1: '1'.repeat(40), size: 1, url: 'https://libraries.minecraft.net/art.jar' },
          classifiers: {
            'natives-windows-64': { path: 'org/lwjgl/lwjgl/lwjgl-platform/2.9.4/lwjgl-platform-2.9.4-natives-windows-64.jar', sha1: '2'.repeat(40), size: 2, url: 'https://libraries.minecraft.net/win64.jar' },
            'natives-windows-32': { path: 'org/lwjgl/lwjgl/lwjgl-platform/2.9.4/lwjgl-platform-2.9.4-natives-windows-32.jar', sha1: '3'.repeat(40), size: 2, url: 'https://libraries.minecraft.net/win32.jar' },
            'natives-linux': { path: 'org/lwjgl/lwjgl/lwjgl-platform/2.9.4/lwjgl-platform-2.9.4-natives-linux.jar', sha1: '4'.repeat(40), size: 2, url: 'https://libraries.minecraft.net/linux.jar' },
          },
        },
        natives: { windows: 'natives-windows-${arch}', linux: 'natives-linux', osx: 'natives-osx' },
        extract: { exclude: ['META-INF/'] },
      },
    ];
    const res = resolveLibraries(libs, createRuleEnvironment(platform), platform, 'minecraft');
    expect(res.classpath.map((l) => l.path)).toEqual(['org/lwjgl/lwjgl/lwjgl-platform/2.9.4/lwjgl-platform-2.9.4.jar']);
    expect(res.natives).toHaveLength(1);
    expect(res.natives[0]).toMatchObject({
      path: 'org/lwjgl/lwjgl/lwjgl-platform/2.9.4/lwjgl-platform-2.9.4-natives-windows-64.jar',
      isNativeExtract: true,
      extractExclude: ['META-INF/'],
    });

    const x86 = detectPlatform({ os: 'windows', arch: 'x86' });
    const res32 = resolveLibraries(libs, createRuleEnvironment(x86), x86, 'minecraft');
    expect(res32.natives[0]!.path).toContain('natives-windows-32');
  });

  it('Fabric 风格库（顶层 url + sha1）可被正确构造下载地址', () => {
    const libs: VersionLibrary[] = [
      { name: 'org.ow2.asm:asm:9.10.1', url: 'https://maven.fabricmc.net/', sha1: 'd'.repeat(40), size: 1234 },
    ];
    const res = resolveLibraries(libs, createRuleEnvironment(platform), platform, 'loader');
    expect(res.classpath[0]).toMatchObject({
      path: 'org/ow2/asm/asm/9.10.1/asm-9.10.1.jar',
      url: 'https://maven.fabricmc.net/org/ow2/asm/asm/9.10.1/asm-9.10.1.jar',
      sha1: 'd'.repeat(40),
      size: 1234,
      source: 'loader',
    });
  });

  it('缺少哈希的库会给出可读错误', () => {
    const libs: VersionLibrary[] = [{ name: 'com.example:nohash:1.0', url: 'https://maven.example.com/' }];
    expect(() => resolveLibraries(libs, createRuleEnvironment(platform), platform, 'minecraft')).toThrowError(/缺少校验哈希/);
  });
});

describe('加载器 profile 合并', () => {
  const vanilla: VersionJson = {
    id: '26.4.1',
    type: 'release',
    mainClass: 'net.minecraft.client.main.Main',
    arguments: { game: ['--username', '${auth_player_name}'], jvm: ['-Djava.library.path=${natives_directory}'] },
    libraries: [
      { name: 'com.example:shared:1.0', downloads: { artifact: { sha1: '1'.repeat(40), size: 1, url: 'https://libraries.minecraft.net/shared-1.0.jar' } } },
      { name: 'com.example:only-vanilla:1.0', downloads: { artifact: { sha1: '2'.repeat(40), size: 1, url: 'https://libraries.minecraft.net/only-vanilla-1.0.jar' } } },
    ],
    javaVersion: { component: 'java-runtime-epsilon', majorVersion: 25 },
    assetIndex: { id: '36', sha1: '3'.repeat(40), url: 'https://piston-meta.mojang.com/36.json' },
  };
  const fabric: VersionJson = {
    id: 'fabric-loader-0.20.1-26.4.1',
    inheritsFrom: '26.4.1',
    mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient',
    arguments: { game: [], jvm: ['-DFabricMcEmu= net.minecraft.client.main.Main '] },
    libraries: [
      { name: 'com.example:shared:1.1', url: 'https://maven.fabricmc.net/', sha1: '4'.repeat(40), size: 2 },
      { name: 'net.fabricmc:fabric-loader:0.20.1', url: 'https://maven.fabricmc.net/', sha1: '5'.repeat(40), size: 3 },
    ],
  };

  it('合并主类、参数与库（加载器的同名库覆盖原版）', () => {
    const merged = mergeLoaderProfile(vanilla, fabric);
    expect(merged.mainClass).toBe('net.fabricmc.loader.impl.launch.knot.KnotClient');
    expect(merged.inheritsFrom).toBeUndefined();
    expect(merged.arguments?.game).toEqual(['--username', '${auth_player_name}']);
    expect(merged.arguments?.jvm).toEqual(['-Djava.library.path=${natives_directory}', '-DFabricMcEmu= net.minecraft.client.main.Main ']);
    expect(merged.libraries.map((l) => l.name)).toEqual([
      'com.example:shared:1.1',
      'com.example:only-vanilla:1.0',
      'net.fabricmc:fabric-loader:0.20.1',
    ]);
    expect(merged.javaVersion).toEqual({ component: 'java-runtime-epsilon', majorVersion: 25 });
    expect(merged.assetIndex?.id).toBe('36');
  });

  it('无加载器时保持原版内容', () => {
    const merged = mergeLoaderProfile(vanilla, null);
    expect(merged.mainClass).toBe('net.minecraft.client.main.Main');
    expect(merged.libraries).toHaveLength(2);
  });
});

describe('镜像映射', () => {
  it('把 Mojang / Fabric 官方 URL 改写为 BMCLAPI 地址', () => {
    expect(toBmclapiUrl('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json')).toBe(
      'https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json',
    );
    expect(toBmclapiUrl('https://libraries.minecraft.net/org/lwjgl/lwjgl/3.4.3-mojang/lwjgl-3.4.3-mojang.jar')).toBe(
      'https://bmclapi2.bangbang93.com/maven/org/lwjgl/lwjgl/3.4.3-mojang/lwjgl-3.4.3-mojang.jar',
    );
    expect(toBmclapiUrl('https://resources.download.minecraft.net/ab/abcdef')).toBe(
      'https://bmclapi2.bangbang93.com/assets/ab/abcdef',
    );
    expect(toBmclapiUrl('https://maven.fabricmc.net/net/fabricmc/fabric-loader/0.20.1/fabric-loader-0.20.1.jar')).toBe(
      'https://bmclapi2.bangbang93.com/maven/net/fabricmc/fabric-loader/0.20.1/fabric-loader-0.20.1.jar',
    );
    expect(toBmclapiUrl('https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml')).toBe(
      'https://bmclapi2.bangbang93.com/maven/net/neoforged/neoforge/maven-metadata.xml',
    );
    expect(toBmclapiUrl('https://meta.fabricmc.net/v2/versions/loader')).toBe(
      'https://bmclapi2.bangbang93.com/fabric-meta/v2/versions/loader',
    );
    expect(toBmclapiUrl('https://api.modrinth.com/v2/project/sodium')).toBeNull();
  });

  it('候选顺序：所选镜像优先，另一源作为回退', () => {
    const official = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
    const bmcl = 'https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json';
    expect(mirrorCandidates(official, 'official')).toEqual([official, bmcl]);
    expect(mirrorCandidates(official, 'bmclapi')).toEqual([bmcl, official]);
    expect(mirrorCandidates('https://api.modrinth.com/v2/search', 'bmclapi')).toEqual(['https://api.modrinth.com/v2/search']);
  });
});
