import { useCallback, useEffect, useState } from 'react';
import type { JobProgress, ServerDetails, WorldImportResult, WorldView } from '../../shared/api';
import type { Profile } from '@lumen/core';
import { call, formatBytes, formatTime, loaderTypeLabel, newJobId } from '../lib';
import { Badge, Modal, ProgressBar, Spinner, useToast } from '../ui';

export function WorldsSection({ progressMap }: { progressMap: Record<string, JobProgress> }) {
  const toast = useToast();
  const [worlds, setWorlds] = useState<WorldView[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [importDialog, setImportDialog] = useState<{ world: WorldView; targetKind: 'profile' | 'server' } | null>(null);

  const load = useCallback(async () => {
    try {
      setWorlds(await call<WorldView[]>('worlds.list'));
    } catch (error) {
      toast.error(error, '读取世界记录失败');
      setWorlds([]);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const scan = async () => {
    setScanning(true);
    try {
      const result = await call<{ scanned: number; added: number; updated: number; worlds: WorldView[] }>('worlds.scan');
      setWorlds(result.worlds);
      toast.success(`已扫描配置与服务端世界：发现 ${result.scanned} 个（新增记录 ${result.added}，更新 ${result.updated}）。只记录路径引用，未复制世界文件。`);
    } catch (error) {
      toast.error(error, '扫描世界失败');
    } finally {
      setScanning(false);
    }
  };

  const removeRecord = async (world: WorldView) => {
    try {
      await call('worlds.remove', { id: world.id });
      toast.info(`已移除世界记录「${world.name}」；世界文件未被删除。`);
      await load();
    } catch (error) {
      toast.error(error, '移除世界记录失败');
    }
  };

  return (
    <div className="card" data-testid="worlds-card">
      <div className="card-head">
        <div>
          <div className="card-title">世界（路径引用）</div>
          <div className="card-sub">
            资源库只扫描并记录世界目录的路径与来源（配置实例 saves/&lt;世界&gt; 或服务端主世界目录），<strong>不把大体积世界文件复制进资源库</strong>；需要传递时由目标配置或服务端发起复制（可在单人游戏端 / 服务端之间迁移）。
          </div>
        </div>
        <button className="btn btn-small btn-primary" onClick={() => void scan()} disabled={scanning} data-testid="worlds-scan-btn">
          {scanning ? '扫描中…' : '扫描配置与服务端世界'}
        </button>
      </div>
      {worlds === null ? (
        <Spinner label="读取世界记录…" />
      ) : worlds.length === 0 ? (
        <div className="muted small">
          还没有世界记录。点击“扫描配置与服务端世界”，启动器会查找各配置实例的 <span className="mono">saves/</span> 目录与服务端主世界目录（包含 level.dat），只记录路径引用。
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table" data-testid="worlds-table">
            <thead>
              <tr>
                <th>世界</th>
                <th style={{ width: 190 }}>来源</th>
                <th style={{ width: 110 }}>状态</th>
                <th>路径</th>
                <th style={{ width: 260 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {worlds.map((world) => (
                <tr key={world.id} data-testid={`world-row-${world.id}`}>
                  <td>
                    <div className="table-title">{world.name}</div>
                    <div className="table-sub">
                      <span className="mono">{world.id}</span>
                      {world.mcVersion ? ` · MC ${world.mcVersion}` : ''}
                      {world.loaderType ? ` · ${loaderTypeLabel(world.loaderType)}` : ''}
                      {world.scannedAt ? ` · 扫描于 ${formatTime(world.scannedAt)}` : ''}
                    </div>
                  </td>
                  <td>
                    <Badge tone={world.sourceKind === 'server' ? 'purple' : 'blue'}>{world.sourceKind === 'server' ? '服务端' : '配置'}</Badge>{' '}
                    <span className="small">{world.sourceLabel}</span>
                  </td>
                  <td>{world.available ? <Badge tone="green">可用</Badge> : <Badge tone="amber" title="来源不存在或目录内缺少 level.dat">不可用</Badge>}</td>
                  <td>
                    <div className="mono small world-path" title={world.resolvedPath ?? world.lastPath ?? ''}>
                      {world.resolvedPath ?? world.lastPath ?? '（来源不存在）'}
                    </div>
                  </td>
                  <td>
                    <div className="inline-row">
                      <button
                        className="btn btn-small"
                        disabled={!world.available}
                        onClick={() => setImportDialog({ world, targetKind: 'profile' })}
                        data-testid={`world-import-profile-${world.id}`}
                      >
                        导入到配置…
                      </button>
                      <button
                        className="btn btn-small"
                        disabled={!world.available}
                        onClick={() => setImportDialog({ world, targetKind: 'server' })}
                        data-testid={`world-import-server-${world.id}`}
                      >
                        导入到服务端…
                      </button>
                      <button className="btn btn-small btn-ghost-danger" onClick={() => void removeRecord(world)} title="只移除世界记录，不删除任何世界文件">
                        移除记录
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {importDialog ? (
        <WorldImportDialog
          world={importDialog.world}
          targetKind={importDialog.targetKind}
          progressMap={progressMap}
          onClose={() => setImportDialog(null)}
          onDone={async (result, targetLabel) => {
            setImportDialog(null);
            toast.success(`已复制世界「${result.worldName}」到 ${targetLabel}：${result.targetPath}（${result.files} 个文件，${formatBytes(result.bytes)}）`);
            await load();
          }}
        />
      ) : null}
    </div>
  );
}

function WorldImportDialog({
  world,
  targetKind,
  progressMap,
  onClose,
  onDone,
}: {
  world: WorldView;
  targetKind: 'profile' | 'server';
  progressMap: Record<string, JobProgress>;
  onClose: () => void;
  onDone: (result: WorldImportResult, targetLabel: string) => Promise<void>;
}) {
  const toast = useToast();
  const [targets, setTargets] = useState<{ id: string; label: string }[] | null>(null);
  const [targetId, setTargetId] = useState('');
  const [targetName, setTargetName] = useState(world.name);
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const progress = jobId ? progressMap[jobId] : undefined;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (targetKind === 'profile') {
          const res = await call<{ profiles: Profile[] }>('profiles.list');
          if (cancelled) return;
          const list = res.profiles.map((p) => ({ id: p.id, label: `${p.name}（MC ${p.minecraft} · ${loaderTypeLabel(p.loader.type)}）` }));
          setTargets(list);
          if (list.length > 0) setTargetId(list[0]!.id);
        } else {
          const list = await call<ServerDetails[]>('servers.list');
          if (cancelled) return;
          const mapped = list.map((s) => ({ id: s.id, label: `${s.name}（${loaderTypeLabel(s.type)} ${s.minecraft} · 主世界目录 ${s.levelName}）` }));
          setTargets(mapped);
          if (mapped.length > 0) setTargetId(mapped[0]!.id);
        }
      } catch (error) {
        if (!cancelled) {
          setTargets([]);
          toast.error(error, '读取目标列表失败');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [targetKind, toast]);

  const submit = async () => {
    if (!targetId) return;
    const id = `world-import-${newJobId()}`;
    setJobId(id);
    setBusy(true);
    try {
      const result =
        targetKind === 'profile'
          ? await call<WorldImportResult>('worlds.importProfile', {
              worldId: world.id,
              profileId: targetId,
              targetName: targetName.trim() || world.name,
              overwrite,
              jobId: id,
            })
          : await call<WorldImportResult>('worlds.importServer', { worldId: world.id, serverId: targetId, overwrite, jobId: id });
      const targetLabel = targetKind === 'profile' ? `配置 ${targetId}` : `服务端 ${targetId}`;
      await onDone(result, targetLabel);
    } catch (error) {
      toast.error(error, '导入世界失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`导入世界：${world.name}`}
      width={620}
      onClose={busy ? () => undefined : onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={() => void submit()} disabled={busy || !targetId} data-testid="world-import-submit">
            {busy ? '正在复制世界…' : targetKind === 'profile' ? '复制到配置' : '复制到服务端'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div className="muted small">
          来源：{world.sourceLabel} · <span className="mono">{world.resolvedPath ?? world.lastPath ?? '（不可用）'}</span>
        </div>
        {targets === null ? (
          <Spinner label="读取目标列表…" />
        ) : targets.length === 0 ? (
          <div className="banner banner-warn">
            {targetKind === 'profile' ? '还没有游戏配置；请先在“配置”页创建配置。' : '还没有服务端实例；请先在“服务端”页创建服务端。'}
          </div>
        ) : (
          <>
            <label className="field">
              <span className="field-label">{targetKind === 'profile' ? '目标配置' : '目标服务端'}</span>
              <select className="select" value={targetId} onChange={(e) => setTargetId(e.target.value)} disabled={busy} data-testid="world-import-target">
                {targets.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
            {targetKind === 'profile' ? (
              <label className="field">
                <span className="field-label">目标世界文件夹名（saves/&lt;名称&gt;）</span>
                <input className="input" value={targetName} onChange={(e) => setTargetName(e.target.value)} disabled={busy} data-testid="world-import-name" />
              </label>
            ) : (
              <div className="muted small">世界将复制到服务端主世界目录（由 server.properties 的 level-name 决定）；目标服务端必须处于停止状态。</div>
            )}
            <label className="checkbox-line">
              <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} disabled={busy} data-testid="world-import-overwrite" />
              <span>
                若目标世界已存在则<strong>覆盖</strong>（会先删除目标世界文件夹，不可撤销；默认拒绝覆盖，改用其它名称更安全）
              </span>
            </label>
          </>
        )}
        {progress ? <ProgressBar progress={progress} /> : null}
        <div className="muted small">资源库只记录世界路径引用；点击复制后才由目标配置/服务端发起文件复制。正在运行的来源或目标游戏/服务端需先关闭。</div>
      </div>
    </Modal>
  );
}
