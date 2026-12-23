import { unzipSync, strFromU8 } from 'fflate';
import { hashBuffer } from '../net/downloader';
import { loaderDisplayName, modSideFromFabricEnvironment, type LoaderType, type ModSide } from '../profile/schema';
import { compareVersionNumbers, satisfiesMavenRange, satisfiesSemverRange } from '../versions';

export type ImportKind = 'mod' | 'resourcepack';
export type ImportFormat = 'fabric' | 'quilt' | 'forge' | 'neoforge' | 'resourcepack' | 'unknown';

export interface ImportTarget {
  minecraft: string;
  loader: { type: LoaderType; version?: string };
  /** 目标环境：客户端 Profile（默认）或服务端实例（用于仅客户端/仅服务端模组判断） */
  environment?: 'client' | 'server';
}

export interface ImportInspection {
  kind: ImportKind;
  filename: string;
  size: number;
  sha1: string;
  sha512: string;
  /** 是否识别为对应类型的文件（模组元数据 / pack.mcmeta） */
  recognized: boolean;
  format: ImportFormat;
  modId?: string;
  name?: string;
  version?: string;
  /** 模组声明的可用加载器（如 fabric / forge / neoforge / quilt） */
  loaders: string[];
  /** 模组适用侧（仅客户端 / 仅服务端 / 双端 / 未知）；仅模组有该字段 */
  side?: ModSide;
  /** 供界面展示的 MC 版本约束（原始描述） */
  mcConstraint?: string;
  /** 供界面展示的加载器版本约束（原始描述） */
  loaderConstraint?: string;
  /** 资源包声明的格式号 */
  packFormat?: number;
  supportedFormats?: { min: number; max: number };
  /** 与目标配置是否兼容（reasons 为空且已识别） */
  compatible: boolean;
  /** 未能执行版本检查（例如未知 MC 版本的资源包格式、未指定资源版本约束） */
  checkSkipped?: boolean;
  /** 不兼容原因（人类可读） */
  reasons: string[];
  notes: string[];
}

const METADATA_FILES = new Set([
  'fabric.mod.json',
  'quilt.mod.json',
  'META-INF/mods.toml',
  'META-INF/neoforge.mods.toml',
  'META-INF/MANIFEST.MF',
  'mcmod.info',
  'pack.mcmeta',
]);

function unzipMetadata(bytes: Buffer): Record<string, Uint8Array> {
  return unzipSync(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), {
    filter: (file) => METADATA_FILES.has(file.name.replace(/\\/g, '/')),
  });
}

function readText(entries: Record<string, Uint8Array>, name: string): string | null {
  const data = entries[name];
  if (!data) return null;
  try {
    return strFromU8(data);
  } catch {
    return null;
  }
}

// ------------------------------ 极简 TOML 解析（mods.toml 所需子集） ------------------------------

interface TomlSection {
  name: string;
  values: Record<string, string>;
}

interface TomlDocument {
  top: Record<string, string>;
  sections: TomlSection[];
}

function stripTomlComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"' && !inSingle && line[i - 1] !== '\\') inDouble = !inDouble;
    else if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '#' && !inDouble && !inSingle) return line.slice(0, i);
  }
  return line;
}

function unquoteToml(raw: string): string {
  const text = raw.trim();
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    try {
      if (text.startsWith('"')) return JSON.parse(text) as string;
    } catch {
      /* fallthrough */
    }
    return text.slice(1, -1);
  }
  return text;
}

export function parseSimpleToml(text: string): TomlDocument {
  const doc: TomlDocument = { top: {}, sections: [] };
  let current: TomlSection | null = null;
  for (const rawLine of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    const arrayHeader = /^\[\[(.+)\]\]$/.exec(line);
    if (arrayHeader) {
      current = { name: arrayHeader[1]!.trim(), values: {} };
      doc.sections.push(current);
      continue;
    }
    const tableHeader = /^\[(.+)\]$/.exec(line);
    if (tableHeader) {
      current = { name: tableHeader[1]!.trim(), values: {} };
      doc.sections.push(current);
      continue;
    }
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (!key || key.includes(' ') && !key.startsWith('"')) {
      // 不支持多行复杂值；仍尝试按首个 token 处理
    }
    const target = current ? current.values : doc.top;
    target[key] = unquoteToml(value);
  }
  return doc;
}

// ------------------------------ 元数据解析 ------------------------------

interface InspectedModMeta {
  format: ImportFormat;
  modId?: string;
  name?: string;
  version?: string;
  loaders: string[];
  mcConstraint?: string;
  loaderConstraint?: string;
  notes: string[];
  /** 适用侧（Fabric environment / 旧 mcmod.info 标记等；无法判断时为 unknown） */
  side: ModSide;
  /** 供兼容性判定的检查函数（返回不兼容原因列表） */
  check: (target: ImportTarget) => string[];
}

function loaderNameList(loaders: string[]): string {
  const labels: Record<string, string> = { vanilla: '原版', fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', quilt: 'Quilt' };
  return loaders.map((l) => labels[l] ?? l).join(' / ');
}

function checkLoaderFamily(meta: InspectedModMeta, target: ImportTarget, reasons: string[]): void {
  if (target.loader.type === 'vanilla') {
    reasons.push('原版配置不能使用模组（请先将加载器切换为 Fabric / Forge / NeoForge）');
    return;
  }
  if (meta.loaders.length > 0 && !meta.loaders.includes(target.loader.type)) {
    reasons.push(`加载器不匹配：该文件适用于 ${loaderNameList(meta.loaders)}，当前配置为 ${loaderDisplayName(target.loader.type)}`);
  }
}

function checkModSide(side: ModSide, target: ImportTarget, reasons: string[]): void {
  if (side === 'client' && target.environment === 'server') {
    reasons.push('模组适用侧不匹配：该模组仅适用于客户端，不能用于服务端');
  } else if (side === 'server' && (target.environment ?? 'client') === 'client') {
    reasons.push('模组适用侧不匹配：该模组仅适用于服务端，客户端无需安装');
  }
}

function inspectFabricMod(json: {
  id?: string;
  name?: string;
  version?: string;
  environment?: string;
  depends?: Record<string, string | string[] | undefined>;
}): InspectedModMeta {
  const notes: string[] = [];
  const mcDep = json.depends?.minecraft;
  const mcConstraint = Array.isArray(mcDep) ? mcDep.join(' || ') : mcDep;
  const loaderDep = json.depends?.fabricloader;
  const loaderConstraint = Array.isArray(loaderDep) ? loaderDep.join(' || ') : loaderDep;
  const meta: InspectedModMeta = {
    format: 'fabric',
    modId: json.id,
    name: json.name ?? json.id,
    version: json.version,
    loaders: ['fabric'],
    side: modSideFromFabricEnvironment(json.environment),
    mcConstraint,
    loaderConstraint,
    notes,
    check: (target) => {
      const reasons: string[] = [];
      checkLoaderFamily(meta, target, reasons);
      if (mcConstraint && !satisfiesSemverRange(target.minecraft, mcConstraint)) {
        reasons.push(`Minecraft 版本不匹配：模组要求 ${mcConstraint}，当前配置为 ${target.minecraft}`);
      }
      if (!mcConstraint) notes.push('模组未声明 minecraft 依赖版本，跳过 MC 版本检查');
      if (loaderConstraint && target.loader.type === 'fabric' && target.loader.version) {
        if (!satisfiesSemverRange(target.loader.version, loaderConstraint)) {
          reasons.push(`加载器版本不匹配：模组要求 Fabric Loader ${loaderConstraint}，当前配置为 ${target.loader.version}`);
        }
      }
      return reasons;
    },
  };
  return meta;
}

function inspectQuiltMod(json: {
  environment?: string;
  minecraft?: { environment?: string };
  quilt_loader?: {
    id?: string;
    version?: string;
    metadata?: { name?: string };
    depends?: { id?: string; versions?: string }[];
  };
}): InspectedModMeta {
  const loader = json.quilt_loader ?? {};
  const mcDep = (loader.depends ?? []).find((d) => d?.id === 'minecraft')?.versions;
  const quiltEnv = json.minecraft?.environment ?? json.environment;
  const side: ModSide = quiltEnv === 'client' ? 'client' : quiltEnv === 'server' ? 'server' : quiltEnv === '*' ? 'both' : 'unknown';
  const meta: InspectedModMeta = {
    format: 'quilt',
    modId: loader.id,
    name: loader.metadata?.name ?? loader.id,
    version: loader.version,
    loaders: ['quilt'],
    side,
    mcConstraint: mcDep,
    notes: ['这是 Quilt 模组，本启动器当前仅支持 Fabric / Forge / NeoForge'],
    check: (target) => {
      const reasons: string[] = [];
      checkLoaderFamily(meta, target, reasons);
      if (mcDep && !satisfiesSemverRange(target.minecraft, mcDep)) {
        reasons.push(`Minecraft 版本不匹配：模组要求 ${mcDep}，当前配置为 ${target.minecraft}`);
      }
      return reasons;
    },
  };
  return meta;
}

function inspectForgeFamilyMod(tomlText: string, source: 'mods.toml' | 'neoforge.mods.toml'): InspectedModMeta {
  const doc = parseSimpleToml(tomlText);
  const modsSection = doc.sections.find((s) => s.name === 'mods');
  const modId = modsSection?.values.modId ?? doc.sections.find((s) => s.name.startsWith('dependencies.'))?.name.slice('dependencies.'.length);
  const displayName = modsSection?.values.displayName ?? modsSection?.values.name;
  const version = modsSection?.values.version;
  const depSections = doc.sections.filter((s) => s.name.startsWith('dependencies.'));
  const deps = depSections.map((s) => ({
    modId: (s.values.modId ?? '').toLowerCase(),
    versionRange: s.values.versionRange,
    mandatory: s.values.mandatory !== 'false',
    type: (s.values.type ?? '').toLowerCase(),
  }));
  const depIds = new Set(deps.map((d) => d.modId));
  const modLoader = (doc.top.modLoader ?? '').toLowerCase();

  let format: ImportFormat;
  let loaders: string[];
  const notes: string[] = [];
  if (source === 'neoforge.mods.toml') {
    format = 'neoforge';
    loaders = ['neoforge'];
  } else if (depIds.has('neoforge') || modLoader.includes('neoforge')) {
    format = 'neoforge';
    loaders = ['neoforge'];
  } else if (depIds.has('forge')) {
    format = 'forge';
    loaders = ['forge'];
  } else {
    format = 'forge';
    loaders = ['forge', 'neoforge'];
    notes.push('文件未声明 forge/neoforge 依赖，无法确定加载器家族（按 Forge / NeoForge 通用处理）');
  }

  const mcDep = deps.find((d) => d.modId === 'minecraft' && d.versionRange);
  const loaderDep = deps.find((d) => (d.modId === 'forge' || d.modId === 'neoforge') && d.versionRange);
  const mcConstraint = mcDep?.versionRange;
  const loaderConstraint = loaderDep?.versionRange;

  const meta: InspectedModMeta = {
    format,
    modId,
    name: displayName ?? modId,
    version,
    loaders,
    side: 'unknown',
    mcConstraint,
    loaderConstraint,
    notes,
    check: (target) => {
      const reasons: string[] = [];
      checkLoaderFamily(meta, target, reasons);
      if (mcDep?.versionRange) {
        const range = mcDep.versionRange;
        // 某些 mods.toml 用逗号分隔多个范围（非 Maven 标准），这里直接按 Maven 语义解析；解析不到的软约束按通过处理
        if (!satisfiesMavenRange(target.minecraft, range)) {
          reasons.push(`Minecraft 版本不匹配：模组要求 ${range}，当前配置为 ${target.minecraft}`);
        }
      } else {
        notes.push('模组未声明 minecraft 依赖版本范围，跳过 MC 版本检查');
      }
      if (loaderDep?.versionRange && target.loader.version && target.loader.type === loaderDep.modId) {
        if (!satisfiesMavenRange(target.loader.version, loaderDep.versionRange)) {
          reasons.push(`加载器版本不匹配：模组要求 ${loaderDisplayName(target.loader.type)} ${loaderDep.versionRange}，当前配置为 ${target.loader.version}`);
        }
      }
      return reasons;
    },
  };
  return meta;
}

function inspectLegacyMcmodInfo(text: string): InspectedModMeta | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' && Array.isArray((parsed as { modList?: unknown[] }).modList) ? (parsed as { modList: unknown[] }).modList : [];
  const first = (list as Record<string, unknown>[]).find((item) => item && typeof item === 'object');
  if (!first) return null;
  const mcVersion = typeof first.mcversion === 'string' ? first.mcversion : undefined;
  const legacySide: ModSide = first.clientSideOnly === true ? 'client' : first.serverSideOnly === true ? 'server' : 'unknown';
  const meta: InspectedModMeta = {
    format: 'forge',
    modId: typeof first.modid === 'string' ? first.modid : undefined,
    name: typeof first.name === 'string' ? first.name : undefined,
    version: typeof first.version === 'string' ? first.version : undefined,
    loaders: ['forge'],
    side: legacySide,
    mcConstraint: mcVersion,
    notes: ['旧版 Forge 模组（mcmod.info）'],
    check: (target) => {
      const reasons: string[] = [];
      checkLoaderFamily(meta, target, reasons);
      if (mcVersion && compareVersionNumbers(mcVersion, target.minecraft) !== 0) {
        reasons.push(`Minecraft 版本不匹配：模组标注 mcversion=${mcVersion}，当前配置为 ${target.minecraft}`);
      }
      return reasons;
    },
  };
  return meta;
}

export function inspectModBytes(bytes: Buffer, filename: string, target: ImportTarget | null): ImportInspection {
  const hashes = hashBuffer(bytes, ['sha1', 'sha512']);
  return inspectModInternal(bytes, filename, target, { sha1: hashes.sha1 ?? '', sha512: hashes.sha512 ?? '' });
}

export function inspectModInternal(bytes: Buffer, filename: string, target: ImportTarget | null, hashes: { sha1: string; sha512: string }): ImportInspection {
  const base: ImportInspection = {
    kind: 'mod',
    filename,
    size: bytes.byteLength,
    sha1: hashes.sha1,
    sha512: hashes.sha512,
    recognized: false,
    format: 'unknown',
    loaders: [],
    compatible: false,
    reasons: [],
    notes: [],
  };

  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipMetadata(bytes);
  } catch {
    return { ...base, reasons: ['文件不是有效的 JAR/ZIP 压缩包'] };
  }

  let meta: InspectedModMeta | null = null;
  try {
    const fabricText = readText(entries, 'fabric.mod.json');
    const quiltText = readText(entries, 'quilt.mod.json');
    const neoText = readText(entries, 'META-INF/neoforge.mods.toml');
    const forgeText = readText(entries, 'META-INF/mods.toml');
    const mcmodText = readText(entries, 'mcmod.info');

    if (fabricText) {
      meta = inspectFabricMod(JSON.parse(fabricText.replace(/^\uFEFF/, '')) as Parameters<typeof inspectFabricMod>[0]);
    } else if (quiltText) {
      meta = inspectQuiltMod(JSON.parse(quiltText.replace(/^\uFEFF/, '')) as Parameters<typeof inspectQuiltMod>[0]);
    } else if (neoText) {
      meta = inspectForgeFamilyMod(neoText, 'neoforge.mods.toml');
    } else if (forgeText) {
      meta = inspectForgeFamilyMod(forgeText, 'mods.toml');
    } else if (mcmodText) {
      meta = inspectLegacyMcmodInfo(mcmodText);
    }
  } catch (error) {
    return { ...base, reasons: [`解析模组元数据失败：${error instanceof Error ? error.message : String(error)}`] };
  }

  if (!meta) {
    return { ...base, reasons: ['无法识别的模组文件：缺少 fabric.mod.json / quilt.mod.json / META-INF/mods.toml / META-INF/neoforge.mods.toml / mcmod.info'] };
  }

  const reasons: string[] = [];
  if (target) {
    reasons.push(...meta.check(target));
    checkModSide(meta.side, target, reasons);
  }
  const inspection: ImportInspection = {
    ...base,
    recognized: true,
    format: meta.format,
    modId: meta.modId,
    name: meta.name,
    version: meta.version,
    loaders: meta.loaders,
    side: meta.side,
    mcConstraint: meta.mcConstraint,
    loaderConstraint: meta.loaderConstraint,
    compatible: target ? reasons.length === 0 : true,
    checkSkipped: target ? undefined : true,
    reasons,
    notes: meta.notes,
  };
  return inspection;
}

// ------------------------------ 资源包 ------------------------------

function formatTupleToMajor(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value);
  if (Array.isArray(value) && value.length > 0 && typeof value[0] === 'number') return Math.round(value[0]);
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const minMajor = formatTupleToMajor(obj.major ?? obj.min_inclusive ?? obj.min);
    if (minMajor !== undefined) return minMajor;
  }
  return undefined;
}

function parsePackFormatRange(pack: Record<string, unknown>): { single?: number; min?: number; max?: number } {
  const result: { single?: number; min?: number; max?: number } = {};
  const single = formatTupleToMajor(pack.pack_format ?? pack.format);
  if (single !== undefined) result.single = single;

  // 1.21.9+ 新字段 min_format / max_format（可能是整数或 [major, minor]）
  const minFmt = formatTupleToMajor(pack.min_format);
  const maxFmt = formatTupleToMajor(pack.max_format);
  if (minFmt !== undefined || maxFmt !== undefined) {
    result.min = minFmt ?? single;
    result.max = maxFmt ?? single ?? minFmt;
    return result;
  }

  const supported = pack.supported_formats;
  if (typeof supported === 'number') {
    result.min = supported;
    result.max = supported;
  } else if (Array.isArray(supported) && supported.length >= 2) {
    const lo = formatTupleToMajor(supported[0]);
    const hi = formatTupleToMajor(supported[1]);
    if (lo !== undefined && hi !== undefined) {
      result.min = lo;
      result.max = hi;
    }
  } else if (supported && typeof supported === 'object') {
    const obj = supported as Record<string, unknown>;
    const lo = formatTupleToMajor(obj.min_inclusive ?? obj.min);
    const hi = formatTupleToMajor(obj.max_inclusive ?? obj.max);
    if (lo !== undefined) result.min = lo;
    if (hi !== undefined) result.max = hi;
  }
  if (result.min === undefined && single !== undefined) result.min = single;
  if (result.max === undefined && single !== undefined) result.max = single;
  return result;
}

export function inspectResourcePackBytes(bytes: Buffer, filename: string, target: ImportTarget | null, packFormats: Record<string, number>): ImportInspection {
  const hashes = hashBuffer(bytes, ['sha1', 'sha512']);
  return inspectResourcePackInternal(bytes, filename, target, packFormats, { sha1: hashes.sha1 ?? '', sha512: hashes.sha512 ?? '' });
}

export function inspectResourcePackInternal(
  bytes: Buffer,
  filename: string,
  target: ImportTarget | null,
  packFormats: Record<string, number>,
  hashes: { sha1: string; sha512: string },
): ImportInspection {
  const base: ImportInspection = {
    kind: 'resourcepack',
    filename,
    size: bytes.byteLength,
    sha1: hashes.sha1,
    sha512: hashes.sha512,
    recognized: false,
    format: 'resourcepack',
    loaders: [],
    compatible: false,
    reasons: [],
    notes: [],
  };
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipMetadata(bytes);
  } catch {
    return { ...base, reasons: ['文件不是有效的 ZIP 压缩包'] };
  }
  const text = readText(entries, 'pack.mcmeta');
  if (!text) {
    return { ...base, reasons: ['缺少 pack.mcmeta，无法识别为资源包'] };
  }
  let parsed: { pack?: Record<string, unknown> };
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, '')) as { pack?: Record<string, unknown> };
  } catch (error) {
    return { ...base, reasons: [`pack.mcmeta 不是有效的 JSON：${error instanceof Error ? error.message : String(error)}`] };
  }
  const pack = parsed?.pack;
  if (!pack || typeof pack !== 'object') {
    return { ...base, reasons: ['pack.mcmeta 缺少 pack 字段'] };
  }
  const range = parsePackFormatRange(pack);
  const reasons: string[] = [];
  const notes: string[] = [];
  const inspection: ImportInspection = {
    ...base,
    recognized: true,
    packFormat: range.single,
    supportedFormats: range.min !== undefined && range.max !== undefined ? { min: range.min, max: range.max } : undefined,
    compatible: true,
    checkSkipped: target ? undefined : true,
    reasons,
    notes,
  };
  if (!target) {
    return inspection;
  }
  const targetFormat = packFormats[target.minecraft];
  if (range.min === undefined || range.max === undefined) {
    notes.push('pack.mcmeta 未声明资源包格式号，跳过格式检查');
    inspection.compatible = true;
    return inspection;
  }
  if (targetFormat === undefined) {
    inspection.checkSkipped = true;
    notes.push(`未能确定 Minecraft ${target.minecraft} 的资源包格式版本，跳过格式检查`);
    inspection.compatible = true;
    return inspection;
  }
  const ok = targetFormat >= range.min && targetFormat <= range.max;
  const expected = range.min === range.max ? `${range.min}` : `${range.min}–${range.max}`;
  if (!ok) {
    reasons.push(`资源包格式不匹配：文件支持格式 ${expected}，Minecraft ${target.minecraft} 需要格式 ${targetFormat}`);
    inspection.compatible = false;
  }
  return inspection;
}

/**
 * 统一入口：根据类型检查本地文件。`packFormats` 仅对资源包使用。
 */
export function inspectImportBytes(
  bytes: Buffer,
  filename: string,
  kind: ImportKind,
  target: ImportTarget,
  packFormats: Record<string, number> = {},
): ImportInspection {
  const hashes = hashBuffer(bytes, ['sha1', 'sha512']);
  const normalized = { sha1: hashes.sha1 ?? '', sha512: hashes.sha512 ?? '' };
  return kind === 'resourcepack'
    ? inspectResourcePackInternal(bytes, filename, target, packFormats, normalized)
    : inspectModInternal(bytes, filename, target, normalized);
}

/** 只读取文件元数据（格式 / modId / version / side / 声明的版本约束 / 资源包格式），不做任何兼容性检查（用于资源库入库/标注） */
export function inspectImportMetadata(bytes: Buffer, filename: string, kind: ImportKind, packFormats: Record<string, number> = {}): ImportInspection {
  const hashes = hashBuffer(bytes, ['sha1', 'sha512']);
  const normalized = { sha1: hashes.sha1 ?? '', sha512: hashes.sha512 ?? '' };
  return kind === 'resourcepack'
    ? inspectResourcePackInternal(bytes, filename, null, packFormats, normalized)
    : inspectModInternal(bytes, filename, null, normalized);
}

/** 为资源库中的对象选择安全的文件名（用于从资源库导入为本地文件条目） */
export function pickLibraryFileName(
  meta: { name?: string; modId?: string; version?: string },
  inspection: ImportInspection,
): string {
  const safe = (value: string) => value.replace(/[^A-Za-z0-9._+-]+/g, '_').replace(/^_+|_+$/g, '') || 'file';
  const rawName = (meta.name ?? '').trim();
  if (/\.(jar|zip|mcpack)$/i.test(rawName)) {
    const base = rawName.replace(/^.*[\\/]/, '');
    if (base && base !== '.' && base !== '..') return base;
  }
  if (inspection.kind === 'resourcepack') {
    const base = rawName ? safe(rawName) : 'resourcepack';
    return /\.(zip|mcpack)$/i.test(base) ? base : `${base}.zip`;
  }
  const modId = inspection.modId ?? meta.modId;
  const version = inspection.version ?? meta.version;
  if (modId && version) return sanitizeName(`${modId}-${version}.jar`);
  if (modId) return sanitizeName(`${modId}.jar`);
  if (rawName) {
    const base = safe(rawName);
    return /\.(jar|zip)$/i.test(base) ? base : `${base}.jar`;
  }
  return `${inspection.sha1.slice(0, 12)}.jar`;
}

function sanitizeName(value: string): string {
  return value.replace(/[\\/:*?"<>|]/g, '_').replace(/^.*[\\/]/, '').replace(/^_+|_+$/g, '') || 'file';
}
