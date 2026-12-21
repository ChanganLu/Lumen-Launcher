import type { Arch, OsName, PlatformInfo } from '../platform';

export interface OsRestriction {
  name?: string;
  arch?: string;
  version?: string;
}

export interface Rule {
  action: 'allow' | 'disallow';
  os?: OsRestriction;
  features?: Record<string, boolean>;
}

export interface RuleEnvironment {
  os: OsName;
  osVersion: string;
  arch: Arch;
  features: Record<string, boolean>;
}

export function createRuleEnvironment(platform: PlatformInfo, features: Record<string, boolean> = {}): RuleEnvironment {
  return {
    os: platform.os,
    osVersion: platform.osVersion,
    arch: platform.arch,
    features: { ...features },
  };
}

export function archMatchesRule(ruleArch: string, arch: Arch): boolean {
  const token = ruleArch.toLowerCase();
  if (token === 'x86' || token === 'i386' || token === 'i686') return arch === 'x86';
  if (token === 'x86_64' || token === 'x64' || token === 'amd64') return arch === 'x64';
  if (token === 'arm64' || token === 'aarch64') return arch === 'arm64';
  return false;
}

export function ruleMatches(rule: Rule, env: RuleEnvironment): boolean {
  if (rule.os) {
    const { name, arch, version } = rule.os;
    if (name && name !== env.os) return false;
    if (arch && !archMatchesRule(arch, env.arch)) return false;
    if (version) {
      try {
        if (!new RegExp(`^(?:${version})$`).test(env.osVersion)) return false;
      } catch {
        return false;
      }
    }
  }
  if (rule.features) {
    for (const [key, expected] of Object.entries(rule.features)) {
      const actual = env.features[key] ?? false;
      if (actual !== expected) return false;
    }
  }
  return true;
}

/**
 * Mojang rules 语义：无规则时允许；否则默认禁止，按顺序应用所有匹配的规则，
 * 最后一条匹配规则决定结果。
 */
export function evaluateRules(rules: Rule[] | undefined | null, env: RuleEnvironment): boolean {
  if (!rules || rules.length === 0) return true;
  let allowed = false;
  for (const rule of rules) {
    if (ruleMatches(rule, env)) {
      allowed = rule.action === 'allow';
    }
  }
  return allowed;
}
