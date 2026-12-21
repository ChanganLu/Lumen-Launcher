import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildLaunchCommand,
  createFeatures,
  createRuleEnvironment,
  detectPlatform,
  flattenArguments,
  majorFromJavaVersion,
  normalizeProfile,
  offlineUuid,
  parseJavaProbeOutput,
  planNativeDirectories,
  prepareNatives,
  substituteVariables,
  type LaunchCommandInput,
  type VersionJson,
} from '../src/index';

const platform = detectPlatform({ os: 'windows', arch: 'x64', osVersion: '10.0.19045' });

describe('参数替换与规则展开', () => {
  it('替换 ${placeholder}，未知占位符保持原样并记录', () => {
    const unknown = new Set<string>();
    expect(substituteVariables('--username ${auth_player_name} --x ${unknown_var}', { auth_player_name: 'Steve' }, unknown)).toBe(
      '--username Steve --x ${unknown_var}',
    );
    expect([...unknown]).toEqual(['unknown_var']);
  });

  it('按 rules 与 features 展开参数', () => {
    const list = [
      '--username',
      '${auth_player_name}',
      { rules: [{ action: 'allow' as const, features: { is_demo_user: true } }], value: '--demo' },
      { rules: [{ action: 'allow' as const, features: { has_custom_resolution: true } }], value: ['--width', '${resolution_width}', '--height', '${resolution_height}'] },
      { rules: [{ action: 'allow' as const, os: { name: 'osx' } }], value: '-XstartOnFirstThread' },
    ];
    const env = createRuleEnvironment(platform, { has_custom_resolution: true });
    expect(flattenArguments(list, env)).toEqual(['--username', '${auth_player_name}', '--width', '${resolution_width}', '--height', '${resolution_height}']);
  });
});

describe('离线账号 UUID', () => {
  it('符合 Java UUID.nameUUIDFromBytes("OfflinePlayer:" + name) 的 v3 格式', () => {
    const a = offlineUuid('Steve');
    const b = offlineUuid('Steve');
    const c = offlineUuid('Alex');
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-3[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe('Java 版本解析', () => {
  it('解析 java.version 的各种形式', () => {
    expect(majorFromJavaVersion('25.0.1')).toBe(25);
    expect(majorFromJavaVersion('21.0.7')).toBe(21);
    expect(majorFromJavaVersion('17.0.15')).toBe(17);
    expect(majorFromJavaVersion('1.8.0_51')).toBe(8);
    expect(majorFromJavaVersion('1.7.0_80')).toBe(7);
    expect(majorFromJavaVersion('garbage')).toBe(0);
  });

  it('解析 java -XshowSettings:properties -version 输出', () => {
    const output = `
Property settings:
    java.home = C:\\Users\\admin\\runtime\\epsilon
    java.vendor = Microsoft
    java.version = 25.0.1
    os.arch = amd64

openjdk version "25.0.1" 2025-10-21 LTS
`;
    const probe = parseJavaProbeOutput(output, 'C:\\java\\bin\\java.exe');
    expect(probe).toMatchObject({ path: 'C:\\java\\bin\\java.exe', version: '25.0.1', major: 25, vendor: 'Microsoft', arch: 'amd64' });
    expect(parseJavaProbeOutput('no java here', 'x')).toBeNull();
  });
});

describe('启动命令构建', () => {
  const versionJson: VersionJson = {
    id: 'fabric-loader-0.20.1-26.4.1',
    type: 'release',
    mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient',
    arguments: {
      jvm: [
        { rules: [{ action: 'allow', os: { name: 'osx' } }], value: ['-XstartOnFirstThread'] },
        { rules: [{ action: 'allow', os: { name: 'windows' } }], value: '-XX:HeapDumpPath=MojangTricksIntelDriversForPerformance_javaw.exe_minecraft.exe.heapdump' },
        '-Djava.library.path=${natives_directory}/java',
        '-Djna.tmpdir=${natives_directory}/jna',
        '-Dorg.lwjgl.system.SharedLibraryExtractPath=${natives_directory}/lwjgl',
        '-Dminecraft.launcher.brand=${launcher_name}',
        '-cp',
        '${classpath}',
      ],
      game: [
        '--username',
        '${auth_player_name}',
        '--version',
        '${version_name}',
        '--gameDir',
        '${game_directory}',
        '--assetsDir',
        '${assets_root}',
        '--assetIndex',
        '${assets_index_name}',
        '--uuid',
        '${auth_uuid}',
        '--accessToken',
        '${auth_access_token}',
        '--clientId',
        '${clientid}',
        '--xuid',
        '${auth_xuid}',
        '--versionType',
        '${version_type}',
        { rules: [{ action: 'allow', features: { is_demo_user: true } }], value: '--demo' },
        { rules: [{ action: 'allow', features: { has_custom_resolution: true } }], value: ['--width', '${resolution_width}', '--height', '${resolution_height}'] },
      ],
    },
    libraries: [],
    logging: {
      client: { argument: '-Dlog4j.configurationFile=${path}', file: { id: 'client-1.21.2.xml', sha1: 'a'.repeat(40), size: 10, url: 'https://x' }, type: 'log4j2-xml' },
    },
  };

  const profile = normalizeProfile(
    {
      name: 'Test',
      minecraft: '26.4.1',
      loader: { type: 'fabric', version: '0.20.1' },
      resolution: { width: 1280, height: 720 },
      java: { minMemoryMb: 512, maxMemoryMb: 4096, extraArgs: ['-XX:+UseG1GC'] },
    },
    { id: 'test' },
  );

  function input(overrides?: Partial<LaunchCommandInput>): LaunchCommandInput {
    return {
      profile,
      lock: {
        resolvedAt: '',
        platform: 'windows-x64',
        minecraft: {
          version: '26.4.1',
          versionJsonSha1: '1'.repeat(40),
          client: { url: 'u', sha1: '2'.repeat(40), size: 1 },
          assetIndex: { id: '36', sha1: '3'.repeat(40), url: 'u' },
          java: { majorVersion: 25 },
        },
        loader: { type: 'fabric', version: '0.20.1', effectiveVersionId: 'fabric-loader-0.20.1-26.4.1', mainClass: versionJson.mainClass, effectiveVersionJsonSha1: '4'.repeat(40) },
        libraries: [],
        natives: [],
        mods: [],
        resourcepacks: [],
      },
      versionJson,
      env: createRuleEnvironment(platform, createFeatures(profile)),
      platform,
      instanceRoot: 'C:\\data\\instances\\test',
      librariesDir: 'C:\\data\\instances\\test\\libraries',
      assetsDir: 'C:\\data\\instances\\test\\assets',
      nativesDir: 'C:\\data\\instances\\test\\natives',
      classpath: ['C:\\data\\instances\\test\\libraries\\a.jar', 'C:\\data\\instances\\test\\versions\\26.4.1\\26.4.1.jar'],
      mainClass: versionJson.mainClass,
      auth: { playerName: 'Steve', uuid: offlineUuid('Steve'), accessToken: '0', userType: 'legacy' },
      minMemoryMb: 512,
      maxMemoryMb: 4096,
      extraJvmArgs: ['-XX:+UseG1GC'],
      launcherName: 'lumen-launcher',
      launcherVersion: '0.1.0',
      logConfigPath: 'C:\\data\\instances\\test\\log4j2.xml',
      logConfigArgument: '-Dlog4j.configurationFile=${path}',
      ...overrides,
    };
  }

  it('Windows 下的 JVM 参数：内存、平台规则、路径占位符、日志配置与额外参数', () => {
    const built = buildLaunchCommand(input());
    expect(built.unknownPlaceholders).toEqual([]);
    expect(built.jvmArgs.slice(0, 2)).toEqual(['-Xms512m', '-Xmx4096m']);
    expect(built.jvmArgs).toContain('-Djava.library.path=C:\\data\\instances\\test\\natives/java');
    expect(built.jvmArgs).toContain('-Dorg.lwjgl.system.SharedLibraryExtractPath=C:\\data\\instances\\test\\natives/lwjgl');
    expect(built.jvmArgs).toContain('-Dminecraft.launcher.brand=lumen-launcher');
    expect(built.jvmArgs).toContain('-cp');
    expect(built.jvmArgs).toContain('C:\\data\\instances\\test\\libraries\\a.jar;C:\\data\\instances\\test\\versions\\26.4.1\\26.4.1.jar');
    expect(built.jvmArgs).toContain('-Dlog4j.configurationFile=C:\\data\\instances\\test\\log4j2.xml');
    expect(built.jvmArgs).toContain('-XX:+UseG1GC');
    // 非 macOS 不应包含 -XstartOnFirstThread
    expect(built.jvmArgs).not.toContain('-XstartOnFirstThread');
    expect(built.jvmArgs.some((a) => a.includes('HeapDumpPath'))).toBe(true);
  });

  it('Windows 下的游戏参数：账号信息、版本名、资源索引与自定义分辨率', () => {
    const built = buildLaunchCommand(input());
    const g = built.gameArgs;
    expect(g[g.indexOf('--username') + 1]).toBe('Steve');
    expect(g[g.indexOf('--version') + 1]).toBe('fabric-loader-0.20.1-26.4.1');
    expect(g[g.indexOf('--gameDir') + 1]).toBe('C:\\data\\instances\\test');
    expect(g[g.indexOf('--assetsDir') + 1]).toBe('C:\\data\\instances\\test\\assets');
    expect(g[g.indexOf('--assetIndex') + 1]).toBe('36');
    expect(g[g.indexOf('--uuid') + 1]).toBe(offlineUuid('Steve'));
    expect(g[g.indexOf('--accessToken') + 1]).toBe('0');
    expect(g[g.indexOf('--versionType') + 1]).toBe('release');
    expect(g[g.indexOf('--width') + 1]).toBe('1280');
    expect(g[g.indexOf('--height') + 1]).toBe('720');
    expect(g).not.toContain('--demo');
    expect(g).not.toContain('--userType');
  });

  it('macOS 平台规则启用 -XstartOnFirstThread，类路径分隔符为冒号', () => {
    const mac = detectPlatform({ os: 'osx', arch: 'arm64', osVersion: '15.0' });
    const built = buildLaunchCommand(
      input({
        platform: mac,
        env: createRuleEnvironment(mac, createFeatures(profile)),
        classpath: ['/data/a.jar', '/data/b.jar'],
      }),
    );
    expect(built.jvmArgs).toContain('-XstartOnFirstThread');
    expect(built.jvmArgs).toContain('/data/a.jar:/data/b.jar');
    expect(built.jvmArgs.some((a) => a.includes('HeapDumpPath'))).toBe(false);
  });

  it('没有分辨率配置时不追加 --width/--height', () => {
    const noRes = normalizeProfile({ name: 'Test', minecraft: '26.4.1', loader: { type: 'fabric', version: '0.20.1' } }, { id: 'test' });
    const built = buildLaunchCommand(input({ profile: noRes, env: createRuleEnvironment(platform, createFeatures(noRes)) }));
    expect(built.gameArgs).not.toContain('--width');
  });

  it('旧版 minecraftArguments 字符串同样可用', () => {
    const legacy: VersionJson = {
      id: '1.8.9',
      mainClass: 'net.minecraft.client.main.Main',
      minecraftArguments: '--username ${auth_player_name} --version ${version_name} --gameDir ${game_directory} --assetsDir ${assets_root} --assetIndex ${assets_index_name} --uuid ${auth_uuid} --accessToken ${auth_access_token} --userProperties ${user_properties} --userType ${user_type}',
      libraries: [],
    };
    const built = buildLaunchCommand(input({ versionJson: legacy }));
    expect(built.gameArgs[built.gameArgs.indexOf('--username') + 1]).toBe('Steve');
    expect(built.gameArgs[built.gameArgs.indexOf('--userProperties') + 1]).toBe('{}');
    expect(built.jvmArgs).toContain('-Djava.library.path=C:\\data\\instances\\test\\natives');
  });
});

describe('natives 目录与解压', () => {
  it('从 JVM 参数识别需要创建的子目录（java.library.path / lwjgl / jna / netty）', () => {
    const dirs = planNativeDirectories('C:\\inst\\natives', [
      '-Djava.library.path=${natives_directory}/java',
      '-Djna.tmpdir=${natives_directory}/jna',
      '-Dorg.lwjgl.system.SharedLibraryExtractPath=${natives_directory}/lwjgl',
      '-Dio.netty.native.workdir=${natives_directory}/netty',
      '-Dother=${natives_directory}/../escape',
    ]);
    expect(dirs.map((d) => path.basename(d))).toEqual(['java', 'jna', 'lwjgl', 'netty']);
  });

  let tmpRoot = '';
  beforeEach(async () => {
    tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-natives-test-'));
  });
  afterEach(async () => {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  });

  it('旧版 natives zip：解压到 java.library.path 指向的目录并排除 META-INF 与 .sha1', async () => {
    const jarPath = path.join(tmpRoot, 'natives-win.jar');
    const archive = zipSync({
      'META-INF/MANIFEST.MF': strToU8('Manifest-Version: 1.0'),
      'lwjgl64.dll': strToU8('dll-bytes'),
      'org/lwjgl/OpenAL64.dll': strToU8('openal-bytes'),
      'lwjgl64.dll.sha1': strToU8('ignored'),
      'sub/readme.git': strToU8('ignored'),
    });
    await fsp.writeFile(jarPath, archive);
    const nativesDir = path.join(tmpRoot, 'natives');
    // 先放一个旧文件确认会被清空
    await fsp.mkdir(nativesDir, { recursive: true });
    await fsp.writeFile(path.join(nativesDir, 'stale.txt'), 'old');

    const result = await prepareNatives({
      nativesDir,
      nativeLibs: [{ absPath: jarPath, extractExclude: ['META-INF/'] }],
      jvmArgsTemplate: ['-Djava.library.path=${natives_directory}'],
    });
    expect(result.javaNativeDir).toBe(nativesDir);
    expect(result.extractedFiles).toBe(2);
    expect(await fsp.readFile(path.join(nativesDir, 'lwjgl64.dll'), 'utf8')).toBe('dll-bytes');
    expect(await fsp.readFile(path.join(nativesDir, 'org', 'lwjgl', 'OpenAL64.dll'), 'utf8')).toBe('openal-bytes');
    await expect(fsp.access(path.join(nativesDir, 'META-INF'))).rejects.toThrow();
    await expect(fsp.access(path.join(nativesDir, 'lwjgl64.dll.sha1'))).rejects.toThrow();
    await expect(fsp.access(path.join(nativesDir, 'stale.txt'))).rejects.toThrow();
  });

  it('现代版本（无旧版 natives jar）：只创建子目录，不解压任何文件', async () => {
    const nativesDir = path.join(tmpRoot, 'natives');
    const result = await prepareNatives({
      nativesDir,
      nativeLibs: [],
      jvmArgsTemplate: ['-Djava.library.path=${natives_directory}/java', '-Dorg.lwjgl.system.SharedLibraryExtractPath=${natives_directory}/lwjgl'],
    });
    expect(result.extractedFiles).toBe(0);
    expect(result.javaNativeDir).toBe(path.join(nativesDir, 'java'));
    expect((await fsp.stat(path.join(nativesDir, 'lwjgl'))).isDirectory()).toBe(true);
  });

  it('拒绝 zip 路径穿越', async () => {
    const jarPath = path.join(tmpRoot, 'evil.jar');
    await fsp.writeFile(jarPath, zipSync({ '../evil.txt': strToU8('bad') }));
    await expect(
      prepareNatives({
        nativesDir: path.join(tmpRoot, 'natives'),
        nativeLibs: [{ absPath: jarPath }],
        jvmArgsTemplate: ['-Djava.library.path=${natives_directory}'],
      }),
    ).rejects.toThrow();
  });
});
