import { useEffect, useMemo, useState } from 'react';
import type { ImportProfileToServerResult, JobProgress, ModSide } from '../../shared/api';
import type { Profile, Requirement } from '@lumen/core';
import { call, loaderTypeLabel, modSideLabel, modSideTone, newJobId } from '../lib';
import { Badge, Modal, ProgressBar, Spinner, useToast } from '../ui';

function lockSideFallback(profile: Profile | undefined, req: Requirement): ModSide {
  if (req.local?.side) return req.local.side;
  const locked = profile?.locked?.mods.find(
    (m) =>
      m.source === req.source &&
      ((req.projectId && m.projectId && req.projectId.toLowerCase() === m.projectId.toLowerCase()) ||
        m.project.toLowerCase() === req.project.toLowerCase()),
  );
  return locked?.side ?? 'unknown';
}

function keyFor(req: Requirement): string {
  return `${req.source}:${req.projectId ?? req.project}`;
}

export function ImportProfileServerDialog({
  progressMap,
  onClose,
  onImported,
}: {
  progressMap: Record<string, JobProgress>;
  onClose: () => void;
  onImported: (result: ImportProfileToServerResult) => Promise<void>;
}) {
  const toast = useToast();
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [profileId, setProfileId] = useState('');
  const [name, setName] = useState('');
  const [sides, setSides] = useState<ModSide[] | null>(null);
  const [sidesLoading, setSidesLoading] = useState(false);
  const [sidesError, setSidesError] = useState<string | null>(null);
  const [decisions, setDecisions] = useState<Record<string, boolean>>({});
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
  const resourcepacks = selected?.resourcepacks.length ?? 0;

  // 适用侧以后端解析为准（local → 锁文件 → 资源库元数据/文件 → Modrinth 项目）；不再仅依赖旧锁文件字段
  useEffect(() => {
    if (!profileId) {
      setSides(null);
      setDecisions({});
      return;
    }
    let cancelled = false;
    setSidesLoading(true);
    setSidesError(null);
    setSides(null);
    const profile = profiles?.find((p) => p.id === profileId);
    const modList = profile?.mods ?? [];
    const applyDefaults = (resolved: ModSide[]) => {
      const next: Record<string, boolean> = {};
      modList.forEach((req, index) => {
        const side = resolved[index] ?? lockSideFallback(profile, req);
        next[keyFor(req)] = side !== 'client';
      });
      setDecisions(next);
    };
    call<{ sides: ModSide[] }>('profiles.modSides', { id: profileId })
      .then((res) => {
        if (cancelled) return;
        setSides(res.sides);
        applyDefaults(res.sides);
      })
      .catch((error) => {
        if (cancelled) return;
        setSidesError(error instanceof Error ? error.message : String(error));
        setSides(null);
        // 解析失败时退回锁文件/本地元数据；仍无法判定按“未知（默认保留）”处理
        applyDefaults(modList.map((req) => lockSideFallback(profile, req)));
      })
      .finally(() => {
        if (!cancelled) setSidesLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // profils 只在首次加载时变化；profileId 变更时重新解析
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileId, profiles]);

  const rows = useMemo(() => {
    return mods.map((req, index) => {
      const key = keyFor(req);
      const side: ModSide = sides?.[index] ?? lockSideFallback(selected, req);
      const checked = decisions[key] ?? side !== 'client';
      return { req, index, key, side, checked };
    });
  }, [mods, sides, selected, decisions]);

  const keptCount = rows.filter((r) => r.checked).length;
  const forcedCount = rows.filter((r) => r.checked && r.side === 'client').length;
  const offClientCount = rows.filter((r) => !r.checked && r.side === 'client').length;
  const offManualCount = rows.filter((r) => !r.checked && r.side !== 'client').length;

  const selectProfile = (id: string) => {
    setProfileId(id);
    setSides(null);
    setDecisions({});
    setSidesError(null);
    const profile = profiles?.find((p) => p.id === id);
    if (profile) setName(`${profile.name} 服务端`);
  };

  const toggleMod = (key: string, current: boolean) => {
    setDecisions((prev) => ({ ...prev, [key]: !current }));
  };

  const submit = async () => {
    if (!profileId || !name.trim() || sidesLoading) return;
    const id = `import-profile-${newJobId()}`;
    setJobId(id);
    setBusy(true);
    try {
      const keepMods = rows.filter((r) => r.checked).map((r) => r.key);
      const excludeMods = rows.filter((r) => !r.checked).map((r) => r.key);
      const result = await call<ImportProfileToServerResult>('servers.importProfile', {
        input: { profileId, name: name.trim(), keepMods, excludeMods },
        jobId: id,
      });
      await onImported(result);
    } catch (error) {
      toast.error(error, '从配置导入服务端失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="从游戏配置导入服务端"
      width={720}
      onClose={busy ? () => undefined : onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            className="btn btn-primary"
            onClick={() => void submit()}
            disabled={busy || !profileId || !name.trim() || sidesLoading}
            data-testid="import-profile-server-submit"
          >
            {busy ? '正在创建服务端并导入模组…' : `导入为服务端（保留 ${keptCount} 个模组）`}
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
                <select
                  className="select"
                  value={profileId}
                  onChange={(e) => selectProfile(e.target.value)}
                  disabled={busy}
                  data-testid="import-profile-select"
                >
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
                将保留：Minecraft <b>{selected.minecraft}</b> · 加载器{' '}
                <b>
                  {loaderTypeLabel(selected.loader.type)}
                  {selected.loader.type !== 'vanilla' ? ` ${selected.locked?.loader.version ?? selected.loader.version ?? '（自动）'}` : ''}
                </b>
                ；自动分配空闲端口并生成 server.properties / eula=false 模板（EULA 仍需显式确认）。
              </div>
            ) : null}
            {sidesError ? (
              <div className="banner banner-warn">
                解析模组适用侧失败：{sidesError}（已回退到锁文件/本地元数据，无法判断的模组按“未知/默认保留”显示，可手动切换开关）
              </div>
            ) : null}
            {selected ? (
              <div className="import-profile-mods">
                <div className="import-profile-mods-head">
                  <strong>模组处理</strong>
                  <span className="muted small" data-testid="import-profile-summary">
                    将保留 {keptCount} 个{forcedCount > 0 ? `（其中强制保留仅客户端 ${forcedCount} 个，启动时若不匹配可能报错）` : ''} · 不保留 {offClientCount + offManualCount} 个（仅客户端默认过滤 {offClientCount} 个 · 手动关闭 {offManualCount} 个） · 资源包 {resourcepacks} 个不导入
                  </span>
                </div>
                {sidesLoading ? (
                  <Spinner label="正在解析模组适用侧（客户端 / 服务端 / 双端 / 未知）…" />
                ) : mods.length === 0 ? (
                  <div className="muted small">该配置没有模组。</div>
                ) : (
                  <div className="req-list">
                    {rows.map(({ req, index, key, side, checked }) => {
                      const isClientOnly = side === 'client';
                      const hint = isClientOnly
                        ? checked
                          ? '强制保留：仅客户端模组（启动时若不匹配将由服务端/加载器报错）'
                          : '默认不保留（仅客户端模组）'
                        : checked
                          ? '保留并导入服务端'
                          : '手动设为不保留（不导入服务端）';
                      return (
                        <div className="req-row" key={`${key}:${index}`} data-testid={`import-profile-mod-${index}`}>
                          <div className="req-main">
                            <div className="req-title-line">
                              <span className="req-title">{req.title ?? req.project}</span>
                              <span className="req-slug">{req.project}</span>
                              <Badge tone={modSideTone(side)}>{modSideLabel(side)}</Badge>
                              {req.source === 'local' ? <Badge tone="purple">本地导入</Badge> : null}
                              {isClientOnly && checked ? <Badge tone="red">强制保留</Badge> : null}
                            </div>
                            <div className="req-status">
                              <span className={`muted small ${isClientOnly && checked ? 'keep-hint-warn' : ''}`}>{hint}</span>
                            </div>
                          </div>
                          <div className="req-actions">
                            <div className="keep-switch-wrap">
                              <span className="keep-switch-caption">保留</span>
                              <label className={`yesno-switch ${checked ? 'on' : 'off'}`} title="是 = 保留并导入服务端；否 = 不保留（不导入）">
                                <span className={`yesno-text ${!checked ? 'active' : ''}`}>否</span>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleMod(key, checked)}
                                  disabled={busy}
                                  data-testid={`keep-switch-${index}`}
                                  aria-label={`保留模组 ${req.title ?? req.project}`}
                                />
                                <span className="yesno-track">
                                  <span className="yesno-thumb" />
                                </span>
                                <span className={`yesno-text ${checked ? 'active' : ''}`}>是</span>
                              </label>
                            </div>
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
