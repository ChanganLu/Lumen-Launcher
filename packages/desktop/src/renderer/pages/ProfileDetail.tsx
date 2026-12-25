import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppInfo, JobProgress, ValidationDTO, VersionsResponse } from '../../shared/api';
import type { LauncherConfig, LoaderType, Profile } from '@lumen/core';
import {
  LAUNCH_STATE_LABELS,
  ISSUE_REASON_LABELS,
  call,
  formatBytes,
  formatTime,
  joinPath,
  loaderTypeLabel,
  newJobId,
  shortHash,
  versionTypeTone,
} from '../lib';
import { Badge, ConfirmDialog, Modal, ProgressBar, Spinner, useToast } from '../ui';
import type { LaunchRuntime } from '../App';
import { RequirementSection } from './RequirementSection';

interface ProfileDetailProps {
  appInfo: AppInfo;
  config: LauncherConfig;
  profile: Profile;
  progressMap: Record<string, JobProgress>;
  launchRuntime?: LaunchRuntime;
  running: boolean;
  refreshRunning: () => Promise<void>;
  clearLaunchRuntime: () => void;
  onReload: () => Promise<void>;
  onDeleted: () => void;
}

export function ProfileDetail(props: ProfileDetailProps) {
  const { appInfo, config, profile, progressMap, launchRuntime, running, refreshRunning, clearLaunchRuntime, onReload, onDeleted } = props;
  const toast = useToast();
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<'launch' | 'install' | 'resolve' | 'validate' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showJson, setShowJson] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState(profile.name);
  const logRef = useRef<HTMLPreElement | null>(null);

  const progress = activeJobId ? progressMap[activeJobId] : undefined;
  const logs = launchRuntime?.logs ?? [];
  const launchState = launchRuntime?.state;

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [logs.length]);

  const lock = profile.locked;
  const effectiveShared = config.experimentalSharedStorage && profile.storage.strategy === 'shared';

  const runResolve = async () => {
    setBusyAction('resolve');
    const jobId = `resolve-${newJobId()}`;
    setActiveJobId(jobId);
    try {
      await call<Profile>('profiles.resolve', { id: profile.id, jobId });
      toast.success('已重新解析游戏配置并更新锁文件');
    } catch (error) {
      toast.error(error, '解析失败');
    } finally {
      setBusyAction(null);
      await onReload();
    }
  };

  const runInstall = async () => {
    setBusyAction('install');
    const jobId = `install-${newJobId()}`;
    setActiveJobId(jobId);
    try {
      const report = await call<{ downloaded: number; skipped: number; materialized: number; removed: number; totalFiles: number; strategy: string; durationMs: number }>('profiles.install', {
        id: profile.id,
        jobId,
      });
      toast.success(`安装完成：共 ${report.totalFiles} 个文件，下载 ${report.downloaded}，复用 ${report.skipped}，写入实例 ${report.materialized}，清理过期 ${report.removed}（${(report.durationMs / 1000).toFixed(1)}s）`);
    } catch (error) {
      toast.error(error, '安装失败');
    } finally {
      setBusyAction(null);
      await onReload();
    }
  };

  const runValidate = async () => {
    setBusyAction('validate');
    const jobId = `validate-${newJobId()}`;
    setActiveJobId(jobId);
    try {
      const report = await call<ValidationDTO>('profiles.validate', { id: profile.id, jobId });
      if (report.ok) {
        toast.success(`校验通过：检查 ${report.checked} 个文件（重新哈希 ${report.hashed} 个），物化策略 ${report.strategy}`);
      } else {
        const sample = report.issues.slice(0, 4).map((i) => `${i.path}（${ISSUE_REASON_LABELS[i.reason] ?? i.reason}）`).join('；');
        toast.push({ kind: 'error', message: `发现 ${report.issues.length} 个问题：${sample}${report.issues.length > 4 ? ' 等' : ''}`, suggestion: '直接点击“安装并启动游戏”，启动前会自动补全缺失或损坏的文件。' });
      }
    } catch (error) {
      toast.error(error, '校验失败');
    } finally {
      setBusyAction(null);
    }
  };

  const runLaunch = async () => {
    if (busyAction) return;
    setBusyAction('launch');
    clearLaunchRuntime();
    const jobId = `launch-${newJobId()}`;
    setActiveJobId(jobId);
    try {
      await call<{ pid?: number; logFile: string | null }>('profiles.launch', { id: profile.id, jobId });
      await refreshRunning();
      await onReload();
    } catch (error) {
      toast.error(error, '启动失败');
    } finally {
      setBusyAction(null);
    }
  };

  const stopGame = async () => {
    try {
      const ok = await call<boolean>('profiles.stop', { id: profile.id });
      if (ok) toast.info('已请求停止游戏进程');
      else toast.info('游戏进程已不在运行');
    } catch (error) {
      toast.error(error, '停止失败');
    }
  };

  const openInstanceDir = async () => {
    try {
      const dir = await call<string>('profiles.instanceDir', { id: profile.id });
      await call('shell.openPath', { path: dir });
    } catch (error) {
      toast.error(error, '打开实例目录失败');
    }
  };

  const rename = async () => {
    const name = renameValue.trim();
    if (!name || name === profile.name) {
      setRenameOpen(false);
      return;
    }
    try {
      await call<Profile>('profiles.update', { id: profile.id, patch: { name } });
      toast.success('已重命名');
      setRenameOpen(false);
      await onReload();
    } catch (error) {
      toast.error(error, '重命名失败');
    }
  };

  const deleteProfile = async () => {
    try {
      await call('profiles.delete', { id: profile.id });
      toast.info(`已删除游戏配置「${profile.name}」（实例目录与资源库对象保持不变）`);
      setConfirmDelete(false);
      onDeleted();
    } catch (error) {
      toast.error(error, '删除游戏配置失败');
      setConfirmDelete(false);
    }
  };

  const stateLabel = launchState ? LAUNCH_STATE_LABELS[launchState] ?? launchState : null;
  const isWorking = busyAction !== null;

  return (
    <div className="profile-detail" data-testid="profile-detail">
      <div className="card detail-header">
        <div className="detail-title-row">
          <div>
            <div className="detail-name-line">
              <h2 data-testid="profile-detail-name">{profile.name}</h2>
              <button className="btn btn-small" onClick={() => { setRenameValue(profile.name); setRenameOpen(true); }}>
                重命名
              </button>
              {running ? <Badge tone="green">运行中</Badge> : null}
              {!running && stateLabel ? <Badge tone={launchState === 'failed' ? 'red' : 'blue'}>{stateLabel}</Badge> : null}
            </div>
            <div className="detail-meta-line">
              <span className="mono">ID: {profile.id}</span>
              <span>·</span>
              <span>MC {profile.minecraft}</span>
              <span>·</span>
              <span>
                {loaderTypeLabel(profile.loader.type)}
                {profile.loader.type !== 'vanilla' ? ` ${lock?.loader.version ?? profile.loader.version ?? '自动'}` : ''}
              </span>
              {lock ? (
                <>
                  <span>·</span>
                  <span>需要 Java {lock.minecraft.java.majorVersion}</span>
                </>
              ) : null}
            </div>
          </div>
          <div className="detail-actions">
            <button className="btn btn-primary btn-launch" onClick={() => void runLaunch()} disabled={isWorking} data-testid="launch-btn">
              {busyAction === 'launch' ? '准备启动…' : running ? '再次启动（新实例）' : '安装并启动游戏'}
            </button>
            {running ? (
              <button className="btn btn-danger" onClick={() => void stopGame()} data-testid="stop-btn">
                停止游戏
              </button>
            ) : null}
          </div>
        </div>

        <div className="banner banner-soft">
          <div>
            <b>存储策略：</b>
            {effectiveShared ? (
              <>
                共享只读对象（<b>{config.sharedStorageMethod === 'symlink' ? '符号链接' : '硬链接'}</b>，实验性功能已开启）。手动修改实例中的共享文件可能影响其他实例；复制/移动前请先关闭共享或使用导出。
              </>
            ) : (
              <>复制（默认）——实例目录保存独立的文件副本{profile.storage.strategy === 'shared' ? '（配置请求了共享存储，但实验性开关未开启，已按默认策略使用复制）' : ''}。</>
            )}
          </div>
        </div>

        <div className="detail-toolbar">
          <button className="btn btn-small" onClick={() => void runResolve()} disabled={isWorking} data-testid="resolve-btn">
            {busyAction === 'resolve' ? '解析中…' : '重新解析'}
          </button>
          <button className="btn btn-small" onClick={() => void runInstall()} disabled={isWorking || !lock} data-testid="install-btn">
            {busyAction === 'install' ? '安装中…' : '安装 / 补全文件'}
          </button>
          <button className="btn btn-small" onClick={() => void runValidate()} disabled={isWorking || !lock} data-testid="validate-btn">
            {busyAction === 'validate' ? '校验中…' : '校验实例'}
          </button>
          <button className="btn btn-small" onClick={() => void openInstanceDir()}>
            打开实例目录
          </button>
          <button className="btn btn-small btn-ghost-danger" onClick={() => setConfirmDelete(true)} disabled={running} data-testid="delete-profile-btn">
            删除游戏配置
          </button>
          <span className="toolbar-spacer" />
          <span className="muted small">{lock ? `锁文件更新于 ${formatTime(lock.resolvedAt)}` : '尚未解析'}</span>
        </div>

        {progress && (busyAction === 'install' || busyAction === 'resolve' || busyAction === 'validate' || busyAction === 'launch') ? (
          <div className="detail-progress" data-testid="detail-progress">
            <ProgressBar progress={progress} />
          </div>
        ) : null}

        {launchRuntime && (logs.length > 0 || launchState) ? (
          <div className="launch-console-wrap">
            <div className="launch-console-head">
              <span>
                启动日志 {launchState ? <Badge tone={launchState === 'failed' ? 'red' : launchState === 'running' ? 'green' : 'blue'}>{stateLabel}</Badge> : null}
                {launchRuntime.info?.message ? <span className="muted small"> · {launchRuntime.info.message}</span> : null}
              </span>
              <span className="muted small">{logs.length} 行</span>
            </div>
            <pre className="log-console" ref={logRef} data-testid="launch-log">
              {logs.join('\n') || '（暂无日志）'}
            </pre>
          </div>
        ) : null}
      </div>

      <GameSettingsCard profile={profile} appInfo={appInfo} onReload={onReload} />
      <RequirementSection profile={profile} config={config} kind="mod" onReload={onReload} />
      <RequirementSection profile={profile} config={config} kind="resourcepack" onReload={onReload} />
      <JavaSettingsCard profile={profile} config={config} onReload={onReload} />
      <LockSummaryCard profile={profile} appInfo={appInfo} onShowJson={() => setShowJson(true)} />

      {confirmDelete ? (
        <ConfirmDialog
          title="删除游戏配置"
          danger
          confirmLabel="删除游戏配置"
          message={
            <>
              确认删除游戏配置「{profile.name}」？仅删除锁文件（profiles/{profile.id}.json）；实例目录与资源库对象<strong>不会被删除</strong>，资源库也永远不会根据引用计数自动清理文件。
            </>
          }
          onConfirm={() => void deleteProfile()}
          onCancel={() => setConfirmDelete(false)}
        />
      ) : null}

      {renameOpen ? (
        <Modal
          title="重命名游戏配置"
          width={420}
          onClose={() => setRenameOpen(false)}
          footer={
            <>
              <button className="btn" onClick={() => setRenameOpen(false)}>
                取消
              </button>
              <button className="btn btn-primary" onClick={() => void rename()} data-testid="rename-submit">
                保存
              </button>
            </>
          }
        >
          <input className="input" value={renameValue} onChange={(e) => setRenameValue(e.target.value)} autoFocus onKeyDown={(e) => (e.key === 'Enter' ? void rename() : undefined)} />
        </Modal>
      ) : null}

      {showJson ? (
        <Modal title={`锁文件 JSON：${profile.id}.json`} width={860} onClose={() => setShowJson(false)}>
          <pre className="json-view" data-testid="profile-json">{JSON.stringify(profile, null, 2)}</pre>
        </Modal>
      ) : null}
    </div>
  );
}

function GameSettingsCard({ profile, appInfo, onReload }: { profile: Profile; appInfo: AppInfo; onReload: () => Promise<void> }) {
  const toast = useToast();
  const [instanceDirOpen, setInstanceDirOpen] = useState(false);
  const [resetDirConfirm, setResetDirConfirm] = useState(false);
  const [resettingDir, setResettingDir] = useState(false);
  const currentInstanceDir = profile.instanceDir ?? joinPath(appInfo.dataDir, 'instances', profile.id);

  const resetInstanceDir = async () => {
    setResettingDir(true);
    try {
      await call<Profile>('profiles.update', { id: profile.id, patch: { instanceDir: null }, jobId: `instreset-${newJobId()}` });
      toast.success('已恢复默认实例目录');
      setResetDirConfirm(false);
    } catch (error) {
      toast.error(error, '恢复默认实例目录失败');
      setResetDirConfirm(false);
    } finally {
      setResettingDir(false);
      await onReload();
    }
  };
  const [editing, setEditing] = useState(false);
  const [mcVersion, setMcVersion] = useState(profile.minecraft);
  const [loaderType, setLoaderType] = useState<LoaderType>(profile.loader.type);
  const [loaderVersion, setLoaderVersion] = useState(profile.loader.version ?? '');
  const [versions, setVersions] = useState<VersionsResponse | null>(null);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [loaders, setLoaders] = useState<string[] | null>(null);
  const [defaultLoaderVersion, setDefaultLoaderVersion] = useState<string | undefined>(undefined);
  const [loadersLoading, setLoadersLoading] = useState(false);
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    setMcVersion(profile.minecraft);
    setLoaderType(profile.loader.type);
    setLoaderVersion(profile.loader.version ?? '');
  }, [profile.minecraft, profile.loader.type, profile.loader.version]);

  useEffect(() => {
    if (!editing) return;
    let cancelled = false;
    if (!versions) {
      call<VersionsResponse>('mojang.versions', { force: false })
        .then((res) => {
          if (!cancelled) setVersions(res);
        })
        .catch((error) => {
          if (!cancelled) setVersionsError(error instanceof Error ? error.message : String(error));
        });
    }
    return () => {
      cancelled = true;
    };
  }, [editing, versions]);

  useEffect(() => {
    if (!editing || loaderType === 'vanilla' || !mcVersion) {
      setLoaders(null);
      setDefaultLoaderVersion(undefined);
      return;
    }
    let cancelled = false;
    setLoadersLoading(true);
    setDefaultLoaderVersion(undefined);
    call<{ versions: string[]; defaultVersion?: string }>('loaders.versions', { type: loaderType, minecraft: mcVersion })
      .then((res) => {
        if (!cancelled) {
          setLoaders(res.versions);
          setDefaultLoaderVersion(res.defaultVersion);
        }
      })
      .catch(() => {
        if (!cancelled) setLoaders([]);
      })
      .finally(() => {
        if (!cancelled) setLoadersLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [editing, loaderType, mcVersion]);

  const apply = async () => {
    setApplying(true);
    try {
      await call<Profile>('profiles.update', {
        id: profile.id,
        patch: {
          minecraft: mcVersion,
          loader: { type: loaderType, version: loaderType !== 'vanilla' ? loaderVersion || undefined : undefined },
        },
        jobId: `update-${newJobId()}`,
      });
      toast.success('已更新游戏版本 / 加载器并重新解析');
    } catch (error) {
      toast.error(error, '更新游戏版本 / 加载器失败');
    } finally {
      setApplying(false);
      setEditing(false);
      await onReload();
    }
  };

  const lock = profile.locked;
  const releases = (versions?.versions ?? []).filter((v) => v.type === 'release');
  const others = (versions?.versions ?? []).filter((v) => v.type !== 'release').slice(0, 60);

  return (
    <div className="card" data-testid="game-settings-card">
      <div className="card-head">
        <div>
          <div className="card-title">游戏与加载器</div>
          <div className="card-sub">修改版本或加载器会重新解析锁文件；已下载的旧版本文件不会自动删除。</div>
        </div>
        {!editing ? (
          <button className="btn btn-small" onClick={() => setEditing(true)} data-testid="edit-game-btn">
            修改
          </button>
        ) : null}
      </div>
      {!editing ? (
        <div className="kv-grid">
          <div className="kv">
            <span className="kv-label">Minecraft 版本</span>
            <span className="kv-value" data-testid="game-mc-version">{profile.minecraft}</span>
          </div>
          <div className="kv">
            <span className="kv-label">加载器</span>
            <span className="kv-value">
              {loaderTypeLabel(profile.loader.type)}
              {profile.loader.type !== 'vanilla' ? ` ${lock?.loader.version ?? profile.loader.version ?? '（自动）'}` : ''}
            </span>
          </div>
          <div className="kv">
            <span className="kv-label">生效版本 ID</span>
            <span className="kv-value mono">{lock?.loader.effectiveVersionId ?? '—'}</span>
          </div>
          <div className="kv">
            <span className="kv-label">主类</span>
            <span className="kv-value mono">{lock?.loader.mainClass ?? '—'}</span>
          </div>
          <div className="kv">
            <span className="kv-label">Java 要求</span>
            <span className="kv-value">{lock ? `Java ${lock.minecraft.java.majorVersion}（${lock.minecraft.java.component ?? '自定义'}）` : '解析后确定'}</span>
          </div>
          <div className="kv">
            <span className="kv-label">
              实例目录 {profile.instanceDir ? <Badge tone="purple">自定义</Badge> : <Badge>默认</Badge>}
            </span>
            <span className="kv-value mono" data-testid="instance-dir-value">
              {currentInstanceDir}
            </span>
            <div className="inline-row" style={{ marginTop: 6 }}>
              <button className="btn btn-small" onClick={() => setInstanceDirOpen(true)} data-testid="change-instance-dir-btn">
                更改目录…
              </button>
              {profile.instanceDir ? (
                <button className="btn btn-small btn-ghost-danger" onClick={() => setResetDirConfirm(true)} data-testid="reset-instance-dir-btn">
                  恢复默认
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : (
        <div className="form-grid">
          <div className="form-row-2">
            <label className="field">
              <span className="field-label">Minecraft 版本</span>
              <select className="select" value={mcVersion} onChange={(e) => setMcVersion(e.target.value)} data-testid="edit-mc-select">
                {versions ? (
                  <>
                    <optgroup label="正式版">
                      {releases.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.id}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="快照 / 旧版本">
                      {others.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.id}（{v.type}）
                        </option>
                      ))}
                    </optgroup>
                  </>
                ) : (
                  <option value={mcVersion}>{mcVersion}</option>
                )}
              </select>
              {versionsError ? <span className="field-hint field-hint-error">版本列表获取失败：{versionsError}</span> : null}
            </label>
            <label className="field">
              <span className="field-label">加载器</span>
              <select className="select" value={loaderType} onChange={(e) => { setLoaderType(e.target.value as LoaderType); setLoaderVersion(''); }} data-testid="edit-loader-select">
                <option value="vanilla">原版（Vanilla）</option>
                <option value="fabric">Fabric</option>
                <option value="forge">Forge</option>
                <option value="neoforge">NeoForge</option>
              </select>
              <span className="field-hint">Forge / NeoForge 首次解析会运行官方安装器安装加载器。</span>
            </label>
          </div>
          {loaderType !== 'vanilla' ? (
            <label className="field">
              <span className="field-label">{loaderTypeLabel(loaderType)} 加载器版本</span>
              <select className="select" value={loaderVersion} onChange={(e) => setLoaderVersion(e.target.value)} disabled={loadersLoading} data-testid="edit-loader-version-select">
                <option value="">自动（推荐{defaultLoaderVersion ? `：${defaultLoaderVersion}` : ''}）</option>
                {(loaders ?? []).slice(0, 60).map((l) => (
                  <option key={l} value={l}>
                    {l}
                    {l === defaultLoaderVersion ? '（推荐）' : ''}
                  </option>
                ))}
              </select>
              {loadersLoading ? <span className="field-hint">正在获取加载器列表…</span> : null}
              {loaders && loaders.length === 0 && !loadersLoading ? <span className="field-hint field-hint-error">{loaderTypeLabel(loaderType)} 暂不支持该版本。</span> : null}
            </label>
          ) : null}
          <div className="inline-row">
            <button className="btn btn-primary" onClick={() => void apply()} disabled={applying} data-testid="edit-game-apply">
              {applying ? '正在更新并解析（Forge/NeoForge 首次需运行安装器，可能要几分钟）…' : '应用更改'}
            </button>
            <button className="btn" onClick={() => setEditing(false)} disabled={applying}>
              取消
            </button>
            <span className="muted small">修改后会自动重新解析；若有模组不匹配新版本，会给出提示并可在模组列表中手动覆盖。</span>
          </div>
        </div>
      )}
      {instanceDirOpen ? (
        <InstanceDirModal
          profile={profile}
          currentDir={currentInstanceDir}
          onClose={() => setInstanceDirOpen(false)}
          onChanged={async () => {
            setInstanceDirOpen(false);
            await onReload();
          }}
        />
      ) : null}
      {resetDirConfirm ? (
        <ConfirmDialog
          title="恢复默认实例目录"
          confirmLabel="恢复默认"
          busy={resettingDir}
          message={
            <>
              确认将「{profile.name}」的实例目录恢复为默认位置 <span className="mono">{joinPath(appInfo.dataDir, 'instances', profile.id)}</span>？自定义目录中的文件不会被删除；若默认目录中的文件不完整，下次启动前会从资源库重新物化。
            </>
          }
          onConfirm={() => void resetInstanceDir()}
          onCancel={() => setResetDirConfirm(false)}
        />
      ) : null}
    </div>
  );
}

function InstanceDirModal({
  profile,
  currentDir,
  onClose,
  onChanged,
}: {
  profile: Profile;
  currentDir: string;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const toast = useToast();
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const choose = async () => {
    try {
      const dir = await call<string | null>('dialog.pickDirectory', { title: '选择实例（游戏）目录', defaultPath: currentDir });
      if (dir) setPicked(dir);
    } catch (error) {
      toast.error(error, '选择目录失败');
    }
  };

  const confirm = async () => {
    if (!picked || busy) return;
    setBusy(true);
    try {
      await call<Profile>('profiles.update', { id: profile.id, patch: { instanceDir: picked }, jobId: `inst-${newJobId()}` });
      toast.success('已更新实例目录：下次安装/启动前会在新目录重新物化所需文件');
      await onChanged();
    } catch (error) {
      toast.error(error, '更新实例目录失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="更改实例（游戏）目录"
      width={600}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={() => void confirm()} disabled={!picked || busy} data-testid="confirm-instance-dir-btn">
            {busy ? '保存中…' : '确认更改'}
          </button>
        </>
      }
    >
      <div className="form-grid" data-testid="instance-dir-modal">
        <div className="field">
          <span className="field-label">当前实例目录</span>
          <div className="picked-path">{currentDir}</div>
        </div>
        <div className="field">
          <span className="field-label">新的实例目录（游戏目录：mods / resourcepacks / saves / libraries / assets 都会保存在这里）</span>
          <div className="inline-row">
            <button className="btn" onClick={() => void choose()} disabled={busy} data-testid="pick-instance-dir-btn">
              选择文件夹…
            </button>
            {picked ? (
              <div className="picked-path grow" data-testid="picked-instance-dir">
                {picked}
              </div>
            ) : (
              <span className="muted small">尚未选择</span>
            )}
          </div>
        </div>
        <div className="banner banner-info">
          更改后旧目录不会被自动删除；下次启动或校验时会在新目录从资源库重新物化全部文件（复制或共享只读对象，取决于存储策略与实验性开关），期间会显示进度。锁文件与已选模组版本保持不变。
        </div>
      </div>
    </Modal>
  );
}

function JavaSettingsCard({ profile, config, onReload }: { profile: Profile; config: LauncherConfig; onReload: () => Promise<void> }) {
  const toast = useToast();
  const [minMem, setMinMem] = useState(String(profile.java.minMemoryMb ?? config.java.defaultMinMemoryMb));
  const [maxMem, setMaxMem] = useState(String(profile.java.maxMemoryMb ?? config.java.defaultMaxMemoryMb));
  const [extraArgs, setExtraArgs] = useState(profile.java.extraArgs.join('\n'));
  const [javaPath, setJavaPath] = useState(profile.java.path ?? '');
  const [useResolution, setUseResolution] = useState(Boolean(profile.resolution));
  const [width, setWidth] = useState(String(profile.resolution?.width ?? 854));
  const [height, setHeight] = useState(String(profile.resolution?.height ?? 480));
  const [storage, setStorage] = useState<'copy' | 'shared'>(profile.storage.strategy);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setMinMem(String(profile.java.minMemoryMb ?? config.java.defaultMinMemoryMb));
    setMaxMem(String(profile.java.maxMemoryMb ?? config.java.defaultMaxMemoryMb));
    setExtraArgs(profile.java.extraArgs.join('\n'));
    setJavaPath(profile.java.path ?? '');
    setUseResolution(Boolean(profile.resolution));
    setWidth(String(profile.resolution?.width ?? 854));
    setHeight(String(profile.resolution?.height ?? 480));
    setStorage(profile.storage.strategy);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.updatedAt]);

  const save = async () => {
    const min = Number(minMem);
    const max = Number(maxMem);
    if (!Number.isFinite(min) || !Number.isFinite(max) || min < 128 || max < 256) {
      toast.push({ kind: 'error', message: '内存设置无效', suggestion: '最小内存至少 128 MB，最大内存至少 256 MB。' });
      return;
    }
    if (min > max) {
      toast.push({ kind: 'error', message: '最小内存不能大于最大内存', suggestion: '请调整 JVM 内存设置后重试。' });
      return;
    }
    let resolution: { width: number; height: number } | null = null;
    if (useResolution) {
      const w = Number(width);
      const h = Number(height);
      if (!Number.isFinite(w) || !Number.isFinite(h) || w < 320 || h < 240) {
        toast.push({ kind: 'error', message: '分辨率无效', suggestion: '宽高至少为 320 × 240，或取消“自定义分辨率”复选框。' });
        return;
      }
      resolution = { width: Math.round(w), height: Math.round(h) };
    }
    setSaving(true);
    try {
      const args = extraArgs
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      await call<Profile>('profiles.update', {
        id: profile.id,
        patch: {
          java: {
            minMemoryMb: Math.round(min),
            maxMemoryMb: Math.round(max),
            extraArgs: args,
            // 空字符串表示清除配置级 Java 路径覆盖
            path: javaPath.trim(),
          },
          resolution,
          storage: { strategy: storage },
        },
      });
      toast.success('已保存 Java 与启动设置');
    } catch (error) {
      toast.error(error, '保存设置失败');
    } finally {
      setSaving(false);
      await onReload();
    }
  };

  return (
    <div className="card" data-testid="java-settings-card">
      <div className="card-head">
        <div>
          <div className="card-title">Java 与启动选项</div>
          <div className="card-sub">JVM 参数与用户覆盖项保存在配置的锁文件中；Java 版本由游戏版本要求自动匹配（可在“设置”中全局指定）。</div>
        </div>
      </div>
      <div className="form-grid">
        <div className="form-row-3">
          <label className="field">
            <span className="field-label">最小内存（MB）</span>
            <input className="input" type="number" value={minMem} onChange={(e) => setMinMem(e.target.value)} data-testid="java-min-mem" />
          </label>
          <label className="field">
            <span className="field-label">最大内存（MB）</span>
            <input className="input" type="number" value={maxMem} onChange={(e) => setMaxMem(e.target.value)} data-testid="java-max-mem" />
            <span className="field-hint">默认 {config.java.defaultMinMemoryMb} / {config.java.defaultMaxMemoryMb} MB（来自设置）</span>
          </label>
          <label className="field">
            <span className="field-label">Java 路径覆盖（可选）</span>
            <input className="input" value={javaPath} onChange={(e) => setJavaPath(e.target.value)} placeholder="留空 = 自动选择与游戏匹配的 Java" data-testid="java-path-override" />
          </label>
        </div>
        <div className="form-row-2">
          <label className="field">
            <span className="field-label">额外 JVM 参数（每行一个）</span>
            <textarea className="input textarea" rows={3} value={extraArgs} onChange={(e) => setExtraArgs(e.target.value)} placeholder={'-XX:+UseG1GC\n-Dfml.ignoreInvalidMinecraftCertificates=true'} />
          </label>
          <div className="field">
            <span className="field-label">游戏窗口分辨率</span>
            <label className="radio-line">
              <input type="checkbox" checked={useResolution} onChange={(e) => setUseResolution(e.target.checked)} />
              <span>使用自定义分辨率（覆盖 options.txt 中的窗口尺寸）</span>
            </label>
            <div className="inline-row">
              <input className="input" type="number" value={width} onChange={(e) => setWidth(e.target.value)} disabled={!useResolution} placeholder="宽" style={{ width: 100 }} />
              <span className="muted">×</span>
              <input className="input" type="number" value={height} onChange={(e) => setHeight(e.target.value)} disabled={!useResolution} placeholder="高" style={{ width: 100 }} />
            </div>
          </div>
        </div>
        <div className="field">
          <span className="field-label">实例存储策略（物化方式）</span>
          <div className="storage-options">
            <label className={`storage-option ${storage === 'copy' ? 'selected' : ''}`}>
              <input type="radio" name={`storage-${profile.id}`} checked={storage === 'copy'} onChange={() => setStorage('copy')} data-testid="storage-copy" />
              <div>
                <div className="storage-title">复制（默认）</div>
                <div className="storage-desc">实例目录保存独立副本；手动修改只影响本实例，不占用额外设计成本以外的共享风险。</div>
              </div>
            </label>
            <label className={`storage-option ${storage === 'shared' ? 'selected' : ''} ${config.experimentalSharedStorage ? '' : 'disabled'}`}>
              <input type="radio" name={`storage-${profile.id}`} checked={storage === 'shared'} disabled={!config.experimentalSharedStorage} onChange={() => setStorage('shared')} data-testid="storage-shared" />
              <div>
                <div className="storage-title">
                  共享只读对象（实验性：{config.sharedStorageMethod === 'symlink' ? '符号链接' : '硬链接'}）
                </div>
                <div className="storage-desc">
                  {config.experimentalSharedStorage
                    ? '实例中的库/资源/模组通过链接指向资源库对象。手动修改共享文件可能影响其他实例；复制/移动前请先关闭共享或使用导出。'
                    : '需先在“设置”中开启实验性共享存储并完成二次确认后才可选择。'}
                </div>
              </div>
            </label>
          </div>
        </div>
        <div className="inline-row">
          <button className="btn btn-primary" onClick={() => void save()} disabled={saving} data-testid="save-java-settings">
            {saving ? '保存中…' : '保存设置'}
          </button>
          <span className="muted small">这些修改属于用户覆盖项，不会触发重新解析模组版本。</span>
        </div>
      </div>
    </div>
  );
}

function LockSummaryCard({ profile, appInfo, onShowJson }: { profile: Profile; appInfo: AppInfo; onShowJson: () => void }) {
  const lock = profile.locked;
  const lockMods = useMemo(() => lock?.mods ?? [], [lock]);
  const lockPacks = lock?.resourcepacks ?? [];
  return (
    <div className="card" data-testid="lock-summary-card">
      <div className="card-head">
        <div>
          <div className="card-title">锁文件摘要</div>
          <div className="card-sub">
            锁文件位置：{joinPath(appInfo.dataDir, 'profiles', `${profile.id}.json`)}（人类可读 JSON，记录资源引用、加载器版本、JVM 参数与手动覆盖项）
          </div>
        </div>
        <button className="btn btn-small" onClick={onShowJson}>
          查看完整 JSON
        </button>
      </div>
      {!lock ? (
        <div className="banner banner-warn">
          该配置尚未解析出锁文件。请检查上方或模组列表中的错误提示；修复后点击“重新解析”。
        </div>
      ) : (
        <>
          <div className="kv-grid">
            <div className="kv">
              <span className="kv-label">客户端 Jar</span>
              <span className="kv-value mono" title={lock.minecraft.client.sha1}>
                sha1 {shortHash(lock.minecraft.client.sha1, 16)} · {formatBytes(lock.minecraft.client.size)}
              </span>
            </div>
            <div className="kv">
              <span className="kv-label">资源索引</span>
              <span className="kv-value mono" title={lock.minecraft.assetIndex.sha1}>
                {lock.minecraft.assetIndex.id} · sha1 {shortHash(lock.minecraft.assetIndex.sha1, 16)}
              </span>
            </div>
            <div className="kv">
              <span className="kv-label">依赖库</span>
              <span className="kv-value">{lock.libraries.length} 个 classpath 库 · {lock.natives.length} 个旧版 natives 包</span>
            </div>
            <div className="kv">
              <span className="kv-label">日志配置</span>
              <span className="kv-value mono">{lock.logging ? `${lock.logging.name} · ${shortHash(lock.logging.sha1)}` : '—'}</span>
            </div>
            <div className="kv">
              <span className="kv-label">加载器 profile</span>
              <span className="kv-value mono">{lock.loader.profileSha1 ? `sha1 ${shortHash(lock.loader.profileSha1, 16)}` : '—'}</span>
            </div>
            <div className="kv">
              <span className="kv-label">生效版本 JSON</span>
              <span className="kv-value mono">sha1 {shortHash(lock.loader.effectiveVersionJsonSha1, 16)}</span>
            </div>
          </div>
          {lockMods.length > 0 || lockPacks.length > 0 ? (
            <div className="lock-table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>项目</th>
                    <th>选中版本</th>
                    <th>通道</th>
                    <th>方式</th>
                    <th>文件</th>
                    <th>SHA1</th>
                  </tr>
                </thead>
                <tbody>
                  {[...lockMods, ...lockPacks].map((item) => (
                    <tr key={`${item.source}:${item.projectId ?? item.project}:${item.versionId}`}>
                      <td>
                        <div className="table-title">{item.title}</div>
                        <div className="table-sub">
                          {item.project} · {item.source === 'curseforge' ? 'CurseForge' : 'Modrinth'}
                          {item.dependencyOf ? ` · 依赖自 ${item.dependencyOf}` : ''}
                        </div>
                      </td>
                      <td className="mono">{item.versionNumber}</td>
                      <td>
                        <Badge tone={versionTypeTone(item.versionType)}>{item.versionType}</Badge>
                      </td>
                      <td>
                        <Badge tone={item.mode === 'pinned' ? 'purple' : 'blue'}>{item.mode === 'pinned' ? '手动固定' : '自动'}</Badge>
                      </td>
                      <td className="mono" title={item.filename}>
                        {item.filename}
                      </td>
                      <td className="mono" title={item.sha1 ?? item.md5 ?? ''}>
                        {shortHash(item.sha1 ?? item.md5 ?? '—', 10)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
