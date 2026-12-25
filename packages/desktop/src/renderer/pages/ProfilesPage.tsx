import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppInfo, JobProgress, VersionsResponse } from '../../shared/api';
import type { LauncherConfig, LoaderType, Profile } from '@lumen/core';
import { call, formatTime, loaderTypeLabel } from '../lib';
import { Modal, Spinner, useToast } from '../ui';
import type { LaunchRuntime } from '../App';
import { ProfileDetail } from './ProfileDetail';

interface ProfilesPageProps {
  appInfo: AppInfo;
  config: LauncherConfig;
  progressMap: Record<string, JobProgress>;
  launchRuntime: Record<string, LaunchRuntime>;
  runningIds: string[];
  refreshRunning: () => Promise<void>;
  clearLaunchRuntime: (profileId: string) => void;
}

export function ProfilesPage(props: ProfilesPageProps) {
  const { appInfo, config, progressMap, launchRuntime, runningIds, refreshRunning, clearLaunchRuntime } = props;
  const toast = useToast();
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [errors, setErrors] = useState<{ file: string; message: string }[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedProfile, setSelectedProfile] = useState<Profile | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const selectedRef = useRef<string | null>(null);

  const loadProfile = useCallback(
    async (id: string | null) => {
      if (!id) {
        setSelectedProfile(null);
        return;
      }
      setLoadingProfile(true);
      try {
        const profile = await call<Profile>('profiles.get', { id });
        setSelectedProfile(profile);
      } catch (error) {
        toast.error(error, '读取配置失败');
        setSelectedProfile(null);
      } finally {
        setLoadingProfile(false);
      }
    },
    [toast],
  );

  const reload = useCallback(
    async (selectId?: string | null): Promise<void> => {
      try {
        const res = await call<{ profiles: Profile[]; errors: { file: string; message: string }[] }>('profiles.list');
        setProfiles(res.profiles);
        setErrors(res.errors);
        const want = selectId !== undefined ? selectId : selectedRef.current;
        const nextId = want && res.profiles.some((p) => p.id === want) ? want : res.profiles[0]?.id ?? null;
        selectedRef.current = nextId;
        setSelectedId(nextId);
        await loadProfile(nextId);
      } catch (error) {
        toast.error(error, '读取配置列表失败');
      } finally {
        setLoaded(true);
      }
    },
    [loadProfile, toast],
  );

  useEffect(() => {
    void reload();
    // 只在首次挂载时加载列表
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectProfile = (id: string) => {
    selectedRef.current = id;
    setSelectedId(id);
    void loadProfile(id);
  };

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>游戏配置</h1>
          <p className="page-sub">每个游戏配置保存为一个可读的 JSON 锁文件，记录资源引用、加载器版本、JVM 参数与手动覆盖项。</p>
        </div>
        <button className="btn btn-primary" onClick={() => setShowCreate(true)} data-testid="new-profile-btn">
          + 新建游戏配置
        </button>
      </header>

      {errors.map((err) => (
        <div key={err.file} className="banner banner-warn">
          {err.message}
        </div>
      ))}

      <div className="profiles-layout">
        <div className="card profile-list" data-testid="profile-list">
          <div className="card-title">全部游戏配置（{profiles.length}）</div>
          {!loaded ? (
            <Spinner label="加载中…" />
          ) : profiles.length === 0 ? (
            <div className="muted small">还没有游戏配置。点击右上角“新建游戏配置”选择一个 Minecraft 版本与加载器开始。</div>
          ) : (
            profiles.map((p) => {
              const running = runningIds.includes(p.id);
              const lock = p.locked;
              return (
                <button
                  key={p.id}
                  className={`profile-row ${selectedId === p.id ? 'active' : ''}`}
                  onClick={() => selectProfile(p.id)}
                  data-testid={`profile-row-${p.id}`}
                >
                  <div className="profile-row-top">
                    <span className="profile-name">
                      {running ? <span className="running-dot" title="运行中" /> : null}
                      {p.name}
                    </span>
                    <span className={`badge ${lock ? 'badge-green' : 'badge-amber'}`}>{lock ? '已解析' : '未解析'}</span>
                  </div>
                  <div className="profile-row-meta">
                    MC {p.minecraft} · {loaderTypeLabel(p.loader.type)}
                    {p.loader.type !== 'vanilla' ? ` ${lock?.loader.version ?? p.loader.version ?? '自动'}` : ''}
                  </div>
                  <div className="profile-row-meta subtle">
                    模组 {lock?.mods.filter((m) => !m.dependencyOf).length ?? p.mods.length} · 资源包 {lock?.resourcepacks.length ?? p.resourcepacks.length} · 更新于 {formatTime(p.updatedAt)}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="profile-detail-area">
          {loadingProfile ? (
            <div className="card">
              <Spinner label="加载配置…" />
            </div>
          ) : selectedProfile ? (
            <ProfileDetail
              key={selectedProfile.id}
              appInfo={appInfo}
              config={config}
              profile={selectedProfile}
              progressMap={progressMap}
              launchRuntime={launchRuntime[selectedProfile.id]}
              running={runningIds.includes(selectedProfile.id)}
              refreshRunning={refreshRunning}
              clearLaunchRuntime={() => clearLaunchRuntime(selectedProfile.id)}
              onReload={async () => {
                await reload(selectedProfile.id);
              }}
              onDeleted={async () => {
                selectedRef.current = null;
                await reload(null);
              }}
            />
          ) : (
            <div className="card">
              <div className="empty-state">
                <div className="empty-title">选择或新建一个游戏配置</div>
                <div className="empty-hint">配置决定使用哪个 Minecraft 版本、加载器、模组与 JVM 参数；启动前会自动校验实例并补全缺失文件。</div>
              </div>
            </div>
          )}
        </div>
      </div>

      {showCreate ? (
        <CreateProfileDialog
          config={config}
          onClose={() => setShowCreate(false)}
          onCreated={async (profile) => {
            setShowCreate(false);
            toast.success(`已创建配置「${profile.name}」并完成解析`);
            await reload(profile.id);
          }}
          onFailed={async (error) => {
            setShowCreate(false);
            toast.error(error, '新建游戏配置失败');
            await reload();
          }}
        />
      ) : null}
    </div>
  );
}

function CreateProfileDialog({
  config,
  onClose,
  onCreated,
  onFailed,
}: {
  config: LauncherConfig;
  onClose: () => void;
  onCreated: (profile: Profile) => void;
  onFailed: (error: unknown) => void;
}) {
  const [name, setName] = useState('');
  const [mcVersion, setMcVersion] = useState('');
  const [versions, setVersions] = useState<VersionsResponse | null>(null);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [versionsLoading, setVersionsLoading] = useState(true);
  const [loaderType, setLoaderType] = useState<LoaderType>('vanilla');
  const [loaders, setLoaders] = useState<string[] | null>(null);
  const [defaultLoaderVersion, setDefaultLoaderVersion] = useState<string | undefined>(undefined);
  const [loadersLoading, setLoadersLoading] = useState(false);
  const [loadersError, setLoadersError] = useState<string | null>(null);
  const [loaderVersion, setLoaderVersion] = useState('');
  const [creating, setCreating] = useState(false);

  const loadVersions = useCallback(async (force: boolean) => {
    setVersionsLoading(true);
    setVersionsError(null);
    try {
      const res = await call<VersionsResponse>('mojang.versions', { force });
      setVersions(res);
      setMcVersion((current) => current || res.latest.release);
    } catch (error) {
      setVersionsError(error instanceof Error ? error.message : String(error));
    } finally {
      setVersionsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadVersions(false);
  }, [loadVersions]);

  useEffect(() => {
    if (loaderType === 'vanilla' || !mcVersion) {
      setLoaders(null);
      setDefaultLoaderVersion(undefined);
      return;
    }
    let cancelled = false;
    setLoadersLoading(true);
    setLoadersError(null);
    setLoaderVersion('');
    setDefaultLoaderVersion(undefined);
    call<{ versions: string[]; defaultVersion?: string }>('loaders.versions', { type: loaderType, minecraft: mcVersion })
      .then((res) => {
        if (!cancelled) {
          setLoaders(res.versions);
          setDefaultLoaderVersion(res.defaultVersion);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setLoaders([]);
          setLoadersError(error instanceof Error ? error.message : String(error));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadersLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loaderType, mcVersion]);

  const releases = (versions?.versions ?? []).filter((v) => v.type === 'release');
  const others = (versions?.versions ?? []).filter((v) => v.type !== 'release').slice(0, 60);

  const submit = async () => {
    if (!name.trim() || !mcVersion) return;
    setCreating(true);
    try {
      const profile = await call<Profile>('profiles.create', {
        input: {
          name: name.trim(),
          minecraft: mcVersion,
          loaderType,
          loaderVersion: loaderType !== 'vanilla' && loaderVersion ? loaderVersion : undefined,
        },
        jobId: `create-${mcVersion}`,
      });
      onCreated(profile);
    } catch (error) {
      onFailed(error);
    } finally {
      setCreating(false);
    }
  };

  const loaderUnsupported = loaderType !== 'vanilla' && !loadersLoading && loaders !== null && loaders.length === 0;

  return (
    <Modal
      title="新建游戏配置"
      onClose={onClose}
      width={620}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={creating}>
            取消
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={creating || !name.trim() || !mcVersion || loaderUnsupported} data-testid="create-profile-submit">
            {creating ? '正在创建并解析（Forge/NeoForge 首次会运行安装器，可能需要几分钟）…' : '创建'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <label className="field">
          <span className="field-label">配置名称</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：Fabric 26.4.1 生存" autoFocus data-testid="create-profile-name" />
        </label>
        <label className="field">
          <span className="field-label">Minecraft 版本</span>
          <div className="inline-row">
            <select className="select grow" value={mcVersion} onChange={(e) => setMcVersion(e.target.value)} disabled={versionsLoading} data-testid="create-profile-mc">
              {versionsLoading ? <option value="">加载版本列表…</option> : null}
              {releases.length > 0 ? (
                <optgroup label="正式版">
                  {releases.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.id}
                      {v.id === versions?.latest.release ? '（最新）' : ''}
                    </option>
                  ))}
                </optgroup>
              ) : null}
              {others.length > 0 ? (
                <optgroup label="快照 / 旧版本">
                  {others.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.id}（{v.type}）
                    </option>
                  ))}
                </optgroup>
              ) : null}
            </select>
            <button className="btn" onClick={() => void loadVersions(true)} disabled={versionsLoading}>
              刷新
            </button>
          </div>
          {versionsError ? <span className="field-hint field-hint-error">版本列表获取失败：{versionsError}</span> : null}
          {versions?.stale ? <span className="field-hint">网络不可用，正在使用本地缓存的版本列表。</span> : null}
        </label>
        <div className="form-row-2">
          <label className="field">
            <span className="field-label">加载器</span>
            <select className="select" value={loaderType} onChange={(e) => setLoaderType(e.target.value as LoaderType)} data-testid="create-profile-loader">
              <option value="vanilla">原版（Vanilla）</option>
              <option value="fabric">Fabric</option>
              <option value="forge">Forge</option>
              <option value="neoforge">NeoForge</option>
            </select>
            <span className="field-hint">Forge / NeoForge 首次解析会运行官方安装器安装加载器（NeoForge 在官方源不可达时自动改写为 BMCLAPI 镜像）。</span>
          </label>
          {loaderType !== 'vanilla' ? (
            <label className="field">
              <span className="field-label">{loaderType === 'fabric' ? 'Fabric' : loaderType === 'forge' ? 'Forge' : 'NeoForge'} 加载器版本</span>
              <select className="select" value={loaderVersion} onChange={(e) => setLoaderVersion(e.target.value)} disabled={loadersLoading || loaderUnsupported} data-testid="create-profile-loader-version">
                <option value="">自动（推荐{defaultLoaderVersion ? `：${defaultLoaderVersion}` : ''}）</option>
                {(loaders ?? []).slice(0, 60).map((l) => (
                  <option key={l} value={l}>
                    {l}
                    {l === defaultLoaderVersion ? '（推荐）' : ''}
                  </option>
                ))}
              </select>
              {loadersLoading ? <span className="field-hint">正在获取适用于 {mcVersion} 的加载器列表…</span> : null}
              {loadersError ? <span className="field-hint field-hint-error">{loadersError}</span> : null}
              {loaderUnsupported ? <span className="field-hint field-hint-error">{loaderType === 'fabric' ? 'Fabric' : loaderType === 'forge' ? 'Forge' : 'NeoForge'} 暂不支持 Minecraft {mcVersion}，请选择其它版本或加载器。</span> : null}
            </label>
          ) : (
            <div />
          )}
        </div>
        <div className="banner banner-info">
          将使用离线账号「{config.account.username}」启动（可在“设置”中修改）。创建后会立即解析版本、加载器与默认的 release 通道模组版本。
        </div>
      </div>
    </Modal>
  );
}
