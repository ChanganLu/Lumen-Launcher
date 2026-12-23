import { useEffect, useMemo, useState } from 'react';
import type { JobProgress } from '../../shared/api';
import type { LoaderType, Profile, Requirement } from '@lumen/core';
import { call, loaderTypeLabel, modSideLabel, modSideTone, newJobId } from '../lib';
import { Badge, Modal, ProgressBar, Spinner, useToast } from '../ui';

function lockedSideFor(profile: Profile | undefined, req: Requirement): string {
  if (req.local?.side) return req.local.side;
  const locked = profile?.locked?.mods.find(
    (m) =>
      m.source === req.source &&
      ((req.projectId && m.projectId && req.projectId.toLowerCase() === m.projectId.toLowerCase()) ||
        m.project.toLowerCase() === req.project.toLowerCase()),
  );
  return locked?.side ?? 'unknown';
}

export function ImportProfileServerDialog({
  progressMap,
  onClose,
  onImported,
}: {
  progressMap: Record<string, JobProgress>;
  onClose: () => void;
  onImported: (result: import('../../shared/api').ImportProfileToServerResult) => Promise<void>;
}) {
  const toast = useToast();
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [profileId, setProfileId] = useState('');
  const [name, setName] = useState('');
  const [forceKeep, setForceKeep] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const progress = jobId ? progressMap[jobId] : undefined;

  useEffect(() => {
    let cancelled = false;
    call<{ profiles: Profile[]; errors: { file: string; message: string }[] }>('profiles.list')
      .then((res) => {
        if (cancelled) return;
        setProfiles(res.profiles);
        if (res.profiles.length > 0) {
          const first = res.profiles[0]!;
          setProfileId(first.id);
          setName(`${first.name} 服务端`);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setLoadError(error instanceof Error ? error.message : String(error));
          setProfiles([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const selected = useMemo(() => profiles?.find((p) => p.id === profileId), [profiles, profileId]);
  const mods = selected?.mods ?? [];
  const clientMods = mods.filter((m) => lockedSideFor(selected, m) === 'client');
  const serverMods = mods.length - clientMods.length;
  const resourcepacks = selected?.resourcepacks.length ?? 0;

  const selectProfile = (id: string) => {
    setProfileId(id);
    setForceKeep(new Set());
    const profile = profiles?.find((p) => p.id === id);
    if (profile) setName(`${profile.name} 服务端`);
  };

  const keyFor = (req: Requirement) => `${req.source}:${req.projectId ?? req.project}`;
  const toggleForce = (key: string) => {
    setForceKeep((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const submit = async () => {
    if (!profileId || !name.trim()) return;
    const id = `import-profile-${newJobId()}`;
    setJobId(id);
    setBusy(true);
    try {
      const result = await call<import('../../shared/api').ImportProfileToServerResult>('servers.importProfile', {
        input: { profileId, name: name.trim(), forceKeep: [...forceKeep] },
        jobId: id,
      });
      await onImported(result);
    } catch (error) {
      toast.error(error, '从配置导入服务端失败');
    } finally {
      setBusy(false);
    }
  };

  const loader: LoaderType | undefined = selected?.loader.type;

  return (
    <Modal
      title="从游戏配置导入服务端"
      width={700}
      onClose={busy ? () => undefined : onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={() => void submit()} disabled={busy || !profileId || !name.trim()} data-testid="import-profile-server-submit">
            {busy ? '正在创建服务端并导入模组…' : '导入为服务端'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        {loadError ? <div className="banner banner-warn">读取配置列表失败：{loadError}</div> : null}
        {profiles === null ? (
          <Spinner label="读取配置列表…" />
        ) : profiles.length === 0 ? (
          <div className="muted small">还没有游戏配置可供导入。请先在“配置”页创建配置。</div>
        ) : (
          <>
            <div className="form-row-2">
              <label className="field">
                <span className="field-label">来源游戏配置</span>
                <select className="select" value={profileId} onChange={(e) => selectProfile(e.target.value)} disabled={busy} data-testid="import-profile-select">
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}（MC {p.minecraft} · {loaderTypeLabel(p.loader.type)}）
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">新服务端名称</span>
                <input className="input" value={name} onChange={(e) => setName(e.target.value)} disabled={busy} data-testid="import-profile-server-name" />
              </label>
            </div>
            {selected ? (
              <div className="banner banner-info">
                将保留：Minecraft <b>{selected.minecraft}</b> · 加载器 <b>{loaderTypeLabel(selected.loader.type)}{selected.loader.type !== 'vanilla' ? ` ${selected.locked?.loader.version ?? selected.loader.version ?? '（自动）'}` : ''}</b>；自动分配空闲端口并生成 server.properties / eula=false 模板（EULA 仍需显式确认）。
              </div>
            ) : null}
            {selected ? (
              <div className="import-profile-mods">
                <div className="import-profile-mods-head">
                  <strong>模组处理</strong>
                  <span className="muted small">
                    保留 {serverMods} 个（服务端/双端/未知）· 过滤仅客户端 {clientMods.length} 个 · 资源包 {resourcepacks} 个不导入（服务端不使用客户端资源包）
                  </span>
                </div>
                {mods.length === 0 ? (
                  <div className="muted small">该配置没有模组。</div>
                ) : (
                  <div className="req-list">
                    {mods.map((req, index) => {
                      const side = lockedSideFor(selected, req);
                      const key = keyFor(req);
                      const isClientOnly = side === 'client';
                      return (
                        <div className="req-row" key={`${key}:${index}`} data-testid={`import-profile-mod-${index}`}>
                          <div className="req-main">
                            <div className="req-title-line">
                              <span className="req-title">{req.title ?? req.project}</span>
                              <span className="req-slug">{req.project}</span>
                              <Badge tone={modSideTone(side)}>{modSideLabel(side)}</Badge>
                              {req.source === 'local' ? <Badge tone="purple">本地导入</Badge> : null}
                            </div>
                            <div className="req-status">
                              {isClientOnly ? (
                                <span className="muted small">{forceKeep.has(key) ? '将强制保留（启动时若不匹配可能报错）' : '默认过滤（仅客户端模组）'}</span>
                              ) : (
                                <span className="muted small">将保留并导入服务端</span>
                              )}
                            </div>
                          </div>
                          <div className="req-actions">
                            {isClientOnly ? (
                              <label className="checkbox-line">
                                <input
                                  type="checkbox"
                                  checked={forceKeep.has(key)}
                                  onChange={() => toggleForce(key)}
                                  disabled={busy}
                                  data-testid={`force-keep-${index}`}
                                />
                                <span>强制保留</span>
                              </label>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                {resourcepacks > 0 ? (
                  <div className="muted small">资源包（{resourcepacks} 个）属于客户端资源，不会导入服务端（服务端不加载资源包目录）。</div>
                ) : null}
              </div>
            ) : null}
            {progress ? <ProgressBar progress={progress} /> : null}
          </>
        )}
      </div>
    </Modal>
  );
}
