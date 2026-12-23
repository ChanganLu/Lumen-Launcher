export type MirrorId = 'official' | 'bmclapi';

export interface MirrorDefinition {
  id: MirrorId;
  label: string;
  description: string;
}

export const DEFAULT_MIRROR: MirrorId = 'official';

export const MIRRORS: Record<MirrorId, MirrorDefinition> = {
  official: {
    id: 'official',
    label: 'Mojang 官方源',
    description: '直连 Mojang / Fabric 官方服务器，失败时自动回退到 BMCLAPI 镜像',
  },
  bmclapi: {
    id: 'bmclapi',
    label: 'BMCLAPI 镜像',
    description: 'BMCLAPI（bangbang93）国内镜像，失败时自动回退到官方源',
  },
};

export const BMCLAPI_BASE = 'https://bmclapi2.bangbang93.com';

export const OFFICIAL_URLS = {
  versionManifest: 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
  javaRuntimeManifest:
    'https://piston-meta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json',
  assetsBase: 'https://resources.download.minecraft.net',
  librariesBase: 'https://libraries.minecraft.net',
  mavenBase: 'https://libraries.minecraft.net',
  fabricMeta: 'https://meta.fabricmc.net',
  fabricMaven: 'https://maven.fabricmc.net',
  forgePromotions: 'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json',
  modrinthApi: 'https://api.modrinth.com/v2',
  curseForgeApi: 'https://api.curseforge.com/v1',
  paperFillApi: 'https://fill.papermc.io/v3',
  purpurApi: 'https://api.purpurmc.org/v2',
} as const;

/**
 * 把可被 BMCLAPI 镜像的官方 URL 改写为 BMCLAPI 地址；无法镜像的返回 null。
 */
export function toBmclapiUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  switch (host) {
    case 'piston-meta.mojang.com':
    case 'launchermeta.mojang.com':
    case 'piston-data.mojang.com':
    case 'launcher.mojang.com':
      return `${BMCLAPI_BASE}${parsed.pathname}${parsed.search}`;
    case 'libraries.minecraft.net':
      return `${BMCLAPI_BASE}/maven${parsed.pathname}${parsed.search}`;
    case 'resources.download.minecraft.net':
      return `${BMCLAPI_BASE}/assets${parsed.pathname}${parsed.search}`;
    case 'maven.fabricmc.net':
      return `${BMCLAPI_BASE}/maven${parsed.pathname}${parsed.search}`;
    case 'maven.neoforged.net': {
      // 官方仓库路径为 /releases/...，BMCLAPI 镜像对应 /maven/...（无 releases 段）
      const repoPath = parsed.pathname.startsWith('/releases/') ? parsed.pathname.slice('/releases'.length) : parsed.pathname;
      return `${BMCLAPI_BASE}/maven${repoPath}${parsed.search}`;
    }
    case 'meta.fabricmc.net':
      return `${BMCLAPI_BASE}/fabric-meta${parsed.pathname}${parsed.search}`;
    default:
      return null;
  }
}

/**
 * 给出某个资源的候选 URL 顺序：所选镜像优先，另一个源作为回退。
 */
export function mirrorCandidates(url: string, preferred: MirrorId): string[] {
  const bmcl = toBmclapiUrl(url);
  if (!bmcl) return [url];
  if (preferred === 'bmclapi') return bmcl === url ? [url] : [bmcl, url];
  return [url, bmcl];
}
