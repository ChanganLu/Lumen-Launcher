/** 版本号比较与范围匹配工具（用于模组/资源包导入时的版本检查） */

export function parseVersionParts(version: string): number[] {
  const text = version.trim();
  const core = text.split('-')[0] ?? text;
  return core.split('.').map((segment) => {
    const match = /^\d+/.exec(segment.trim());
    return match ? Number(match[0]) : 0;
  });
}

function compareParts(a: number[], b: number[]): number {
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** 以点分隔的数字版本比较；缺失段按 0 处理（1.21 == 1.21.0） */
export function compareVersionNumbers(a: string, b: string): number {
  return compareParts(parseVersionParts(a), parseVersionParts(b));
}

/**
 * 判断版本是否满足 npm-semver 风格的范围（Fabric mod 的 depends 使用 fabric-semver，语法与 node-semver 类似）：
 * - 支持 `*`、`x`/`X` 通配（如 `1.21.x`）
 * - 支持 `>= > <= < = ~ ^`、空格分隔的 AND、`||` 分隔的 OR、`a - b` 连字符范围
 * - 传入数组表示多个备选范围（OR）
 */
export function satisfiesSemverRange(version: string, range: string | string[] | undefined | null): boolean {
  if (range === undefined || range === null) return true;
  if (Array.isArray(range)) return range.some((part) => satisfiesSemverRange(version, part));
  const text = range.trim();
  if (!text || text === '*') return true;
  return text.split('||').some((part) => matchesSemverPart(version, part.trim()));
}

function isWildcardPart(part: string): boolean {
  return part === '*' || part.toLowerCase() === 'x';
}

function matchesSemverPart(version: string, part: string): boolean {
  if (!part) return true;
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(part);
  if (hyphen) {
    return compareVersionNumbers(version, hyphen[1]!) >= 0 && compareVersionNumbers(version, hyphen[2]!) <= 0;
  }
  const comparators = part.split(/\s+/).filter(Boolean);
  return comparators.every((token) => matchesComparator(version, token));
}

function matchesComparator(version: string, token: string): boolean {
  const match = /^(>=|<=|>|<|=|\^|~)?\s*(.+)$/.exec(token);
  if (!match) return true;
  const op = match[1] ?? '';
  const target = match[2]!.trim();
  if (!target || isWildcardPart(target)) return true;

  const versionParts = parseVersionParts(version);

  // 通配版本：1.21.x / 1.x / 1.21.*
  const targetParts = target.split('.');
  const wildcardIndex = targetParts.findIndex((p) => isWildcardPart(p));
  if (wildcardIndex >= 0) {
    const base = targetParts.slice(0, wildcardIndex).map((p) => Number(p) || 0);
    if (base.length === 0) return true;
    const lower = base;
    const upper = [...base];
    upper[upper.length - 1] = (upper[upper.length - 1] ?? 0) + 1;
    return compareParts(versionParts, lower) >= 0 && compareParts(versionParts, upper) < 0;
  }

  const cmp = compareParts(versionParts, parseVersionParts(target));
  switch (op) {
    case '>=':
      return cmp >= 0;
    case '>':
      return cmp > 0;
    case '<=':
      return cmp <= 0;
    case '<':
      return cmp < 0;
    case '=':
      return cmp === 0;
    case '~': {
      const base = parseVersionParts(target);
      const upper = base.length >= 2 ? [base[0] ?? 0, (base[1] ?? 0) + 1, 0] : [(base[0] ?? 0) + 1, 0, 0];
      return cmp >= 0 && compareParts(versionParts, upper) < 0;
    }
    case '^': {
      const base = parseVersionParts(target);
      const upper = [(base[0] ?? 0) + 1, 0, 0];
      return cmp >= 0 && compareParts(versionParts, upper) < 0;
    }
    default:
      return cmp === 0;
  }
}

interface MavenRestriction {
  lo?: string;
  hi?: string;
  loInclusive: boolean;
  hiInclusive: boolean;
}

/**
 * 判断版本是否满足 Maven 风格版本范围（Forge / NeoForge 的 mods.toml 使用）：
 * - `[1.20.1,1.21)`、`[26.1,)`、`(,1.21]`、`[1.20,1.21),[1.22,)`（多个区间为 OR）
 * - `[1.20.1]` 表示精确版本
 * - 没有方括号/圆括号的“推荐版本”（如 `1.20.1`）按 Maven 语义视为软约束，任何版本都可接受（返回 true）
 */
export function satisfiesMavenRange(version: string, range: string | undefined | null): boolean {
  if (!range) return true;
  const text = range.trim();
  if (!text) return true;
  const restrictions: MavenRestriction[] = [];
  const re = /([\[(])([^\[\]()]*)([\])])/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const open = match[1]!;
    const inner = match[2]!.trim();
    const close = match[3]!;
    if (!inner.includes(',')) {
      if (inner) restrictions.push({ lo: inner, hi: inner, loInclusive: true, hiInclusive: true });
      continue;
    }
    const comma = inner.indexOf(',');
    const lo = inner.slice(0, comma).trim() || undefined;
    const hi = inner.slice(comma + 1).trim() || undefined;
    restrictions.push({ lo, hi, loInclusive: open === '[', hiInclusive: close === ']' });
  }
  if (restrictions.length === 0) return true;
  return restrictions.some((r) => {
    if (r.lo) {
      const c = compareVersionNumbers(version, r.lo);
      if (c < 0 || (c === 0 && !r.loInclusive)) return false;
    }
    if (r.hi) {
      const c = compareVersionNumbers(version, r.hi);
      if (c > 0 || (c === 0 && !r.hiInclusive)) return false;
    }
    return true;
  });
}
