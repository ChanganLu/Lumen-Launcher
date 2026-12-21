import crypto from 'node:crypto';

/** 与 Java UUID.nameUUIDFromBytes("OfflinePlayer:" + name) 一致的离线 UUID（v3） */
export function offlineUuid(name: string): string {
  const hash = crypto.createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest();
  hash[6] = (hash[6]! & 0x0f) | 0x30;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function normalizeUuid(value: string): string {
  return value.replace(/-/g, '').toLowerCase();
}
