import type {
  ConfigPatch,
  ImportInspection,
  ImportKind,
  PublicAccount,
  CreateProfileInput,
  EffectiveStrategy,
  FabricLoaderEntry,
  ImportProfileToServerResult,
  ServerProcessInfo,
  WorldBackupView,
  WorldImportResult,
  WorldScanResult,
  WorldView,
  JobProgress,
  JavaProbe,
  LaunchState,
  LaunchStateInfo,
  LauncherConfig,
  LibraryFileCandidate,
  LibraryStats,
  LoaderType,
  ModSide,
  Profile,
  ProfilePatch,
  ProjectKind,
  ProjectSearchHit,
  ProjectVersionsDTO,
  ProvisionedRuntime,
  Requirement,
  ServerBuildSummary,
  ServerDetails,
  ServerType,
  StabilityChannel,
  UserFacingError,
  VersionManifestEntry,
} from '@lumen/core';

export interface AppInfo {
  version: string;
  platform: string;
  runtimePlatformKey: string;
  dataDir: string;
  defaultMirror: string;
  mirrors: { id: string; label: string; description: string }[];
}

export interface InstallResultDTO {
  profileId: string;
  strategy: string;
  effectiveStrategy: EffectiveStrategy;
  downloaded: number;
  skipped: number;
  materialized: number;
  unchanged: number;
  removed: number;
  totalFiles: number;
  durationMs: number;
}

export interface ValidationIssueDTO {
  path: string;
  reason: 'missing' | 'size-mismatch' | 'hash-mismatch' | 'not-materialized' | 'extra-file';
}

export interface ValidationDTO {
  ok: boolean;
  checked: number;
  hashed: number;
  issues: ValidationIssueDTO[];
  strategy: string;
}

export interface LaunchStartDTO {
  pid?: number;
  logFile: string | null;
  dryRun: boolean;
}

export interface RebuildResultDTO {
  scanned: number;
  totalBytes: number;
  added: number;
  updated: number;
  droppedFromIndex: number;
  corrupted: string[];
}

export interface DeviceCodeInfoDTO {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  intervalSeconds: number;
  expiresInSeconds: number;
  message?: string;
}

export interface DeviceLoginStartDTO {
  flowId: string;
  info: DeviceCodeInfoDTO;
}

export interface SwitchDataDirResultDTO {
  info: AppInfo;
  migrated: boolean;
  files: number;
}

export interface SwitchLibraryDirResultDTO {
  config: LauncherConfig;
  migrated: boolean;
  files: number;
  bytes: number;
}

export type LumenEvent =
  | { type: 'progress'; jobId?: string; progress: JobProgress }
  | { type: 'launch-log'; profileId: string; line: string }
  | { type: 'launch-state'; profileId: string; state: LaunchState; info?: LaunchStateInfo }
  | { type: 'server-log'; serverId: string; line: string }
  | { type: 'server-state'; serverId: string; info: ServerProcessInfo };

export type ApiResult<T> = { ok: true; result: T } | { ok: false; error: UserFacingError };

export interface LumenBridge {
  invoke<T = unknown>(method: string, params?: unknown): Promise<ApiResult<T>>;
  onEvent(listener: (event: LumenEvent) => void): () => void;
}

export interface VersionsResponse {
  latest: { release: string; snapshot: string };
  versions: VersionManifestEntry[];
  stale: boolean;
  fetchedAt: string;
}

export interface RequirementOverrideAuto {
  mode: 'auto';
  channel?: StabilityChannel;
}

export interface RequirementOverridePinned {
  mode: 'pinned';
  versionId: string;
  versionNumber?: string;
}

export type {
  ConfigPatch,
  CreateProfileInput,
  FabricLoaderEntry,
  ImportInspection,
  ImportKind,
  ImportProfileToServerResult,
  ServerProcessInfo,
  WorldBackupView,
  WorldImportResult,
  WorldScanResult,
  WorldView,
  JavaProbe,
  JobProgress,
  LauncherConfig,
  LibraryFileCandidate,
  LibraryStats,
  ModSide,
  LoaderType,
  Profile,
  ProfilePatch,
  ProjectKind,
  ProjectSearchHit,
  ProjectVersionsDTO,
  ProvisionedRuntime,
  PublicAccount,
  Requirement,
  ServerBuildSummary,
  ServerDetails,
  ServerType,
  StabilityChannel,
};
