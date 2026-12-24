import { useCallback, useEffect, useState } from 'react';
import type { JobProgress, ServerDetails, WorldBackupView, WorldImportResult, WorldView } from '../../shared/api';
import type { Profile } from '@lumen/core';
import { ApiError, call, formatBytes, formatTime, loaderTypeLabel, newJobId } from '../lib';
import { Badge, ConfirmDialog, Modal, ProgressBar, Spinner, useToast } from '../ui';

interface ImportSource {
  kind: 'world' | 'backup';
  id: string;
  name: string;
  sourceLabel: string;
  sourcePath: string;
}

export function WorldsPanel({ progressMap, query }: { progressMap: Record<string, JobProgress>; query: string }) {
  const toast = useToast();
  const [worlds, setWorlds] = useState<WorldView[] | null>(null);
  const [backups, setBackups] = useState<WorldBackupView[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [importDialog, setImportDialog] = useState<{ source: ImportSource; targetKind: 'profile' | 'server' } | null>(null);
  const [backupTarget, setBackupTarget] = useState<WorldView | null>(null);
  const [seedTarget, setSeedTarget] = useState<WorldView | null>(null);
  const [deleteBackupTarget, setDeleteBackupTarget] = useState<WorldBackupView | null>(null);
  const [deletingBackup, setDeletingBackup] = useState(false);

  const reloadWorlds = useCallback(async () => {
    try {
      setWorlds(await call<WorldView[]>('worlds.list'));
    } catch (error) {
      toast.error(error, '读取世界记录失败');
      setWorlds([]);
    }
  }, [toast]);

  const reloadBackups = useCallback(async () => {
    try {
      setBackups(await call<WorldBackupView[]>('worlds.backups'));
    } catch (error) {
      toast.error(error, '读取世界备份失败');
      setBackups([]);
    }
  }, [toast]);

  useEffect(() => {
    void reloadWorlds();
    void reloadBackups();
  }, [reloadWorlds, reloadBackups]);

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
      await reloadWorlds();
    } catch (error) {
      toast.error(error, '移除世界记录失败');
    }
  };

  const confirmDeleteBackup = async () => {
    if (!deleteBackupTarget) return;
    setDeletingBackup(true);
    const target = deleteBackupTarget;
    try {
      await call('worlds.deleteBackup', { id: target.id });
      toast.success(`已删除世界备份「${target.name}」（${target.id}）；原始世界不受影响。`);
      setDeleteBackupTarget(null);
      await reloadBackups();
    } catch (error) {
      toast.error(error, '删除世界备份失败');
    } finally {
      setDeletingBackup(false);
    }
  };

  const q = query.trim().toLowerCase();
  const filteredWorlds = (worlds ?? []).filter((w) => {
    if (!q) return true;
    return `${w.name} ${w.id} ${w.sourceLabel} ${w.sourceId} ${w.seed ?? ''} ${w.mcVersion ?? ''} ${w.resolvedPath ?? w.lastPath ?? ''}`.toLowerCase().includes(q);
  });
  const filteredBackups = (backups ?? []).filter((b) => {
    if (!q) return true;
    return `${b.name} ${b.id} ${b.sourceId} ${b.sourceName ?? ''} ${b.seed ?? ''} ${b.mcVersion ?? ''} ${b.sourcePath}`.toLowerCase().includes(q);
  });
  const backupTotalBytes = (backups ?? []).reduce((sum, b) => sum + b.sizeBytes, 0);

  const worldSource = (world: WorldView): ImportSource => ({
    kind: 'world',
    id: world.id,
    name: world.name,
    sourceLabel: world.sourceLabel,
    sourcePath: world.resolvedPath ?? world.lastPath ?? '（来源不可用）',
  });
  const backupSource = (backup: WorldBackupView): ImportSource => ({
    kind: 'backup',
    id: backup.id,
    name: backup.name,
    sourceLabel: `资源库备份 ${backup.id}（来源：${backup.sourceKind === 'server' ? '服务端' : '配置'} ${backup.sourceName ?? backup.sourceId}）`,
    sourcePath: backup.backupPath,
  });

  return (
    <div data-testid="worlds-panel">
      <div className="worlds-toolbar">
        <div className="muted small">
          世界在资源库中按<strong>路径引用</strong>记录（扫描不复制大文件夹）；点击“备份”会把世界副本实际保存到资源库 <span className="mono">world-backups/</span> 并记录种子、体积等；导入/恢复时由目标配置或服务端发起复制。
        </div>
        <button className="btn btn-small btn-primary" onClick={() => void scan()} disabled={scanning} data-testid="worlds-scan-btn">
          {scanning ? '扫描中…' : '扫描配置与服务端世界'}
        </button>
      </div>

      {worlds === null ? (
        <Spinner label="读取世界记录…" />
      ) : worlds.length === 0 ? (
        <div className="muted small">
          还没有世界记录。点击“扫描配置与服务端世界”，启动器会查找各配置实例的 <span className="mono">saves/</span> 目录与服务端主世界目录（包含 level.dat），只记录路径引用与种子，不复制世界文件。
        </div>
      ) : filteredWorlds.length === 0 ? (
        <div className="muted small">没有匹配搜索条件的“世界记录”。</div>
      ) : (
        <div className="table-wrap">
          <table className="table" data-testid="worlds-table">
            <thead>
              <tr>
                <th>世界</th>
                <th style={{ width: 185 }}>来源</th>
                <th style={{ width: 100 }}>状态</th>
                <th style={{ width: 120 }}>种子</th>
                <th>路径</th>
                <th style={{ width: 300 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {filteredWorlds.map((world) => (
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
                    {world.sourceRunning ? (
                      <div>
                        <Badge tone="amber" title="来源正在运行：备份默认拒绝，需确认风险后强制备份；导入/复制也会被拒绝">
                          来源运行中
                        </Badge>
                      </div>
                    ) : null}
                  </td>
                  <td>{world.available ? <Badge tone="green">可用</Badge> : <Badge tone="amber" title="来源不存在或目录内缺少 level.dat">不可用</Badge>}</td>
                  <td>
                    <div className="inline-row">
                      <span className="mono small world-seed" title="生效的世界种子（手动种子优先于 level.dat 自动读取）">
                        {world.seed ?? '未知'}
                      </span>
                      {world.manualSeed !== undefined ? (
                        <Badge tone="blue" title="用户手动输入的种子">
                          手动
                        </Badge>
                      ) : null}
                    </div>
                    <button
                      className="btn btn-small"
                      onClick={() => setSeedTarget(world)}
                      data-testid={`world-set-seed-${world.id}`}
                      title="level.dat 未包含种子或解析失败时，可手动输入世界种子（手动种子优先于自动读取）"
                    >
                      {world.seed === null || world.seed === undefined || world.seed === '' ? '手动设置种子…' : '设置种子…'}
                    </button>
                  </td>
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
                        onClick={() => setImportDialog({ source: worldSource(world), targetKind: 'profile' })}
                        data-testid={`world-import-profile-${world.id}`}
                      >
                        导入到配置…
                      </button>
                      <button
                        className="btn btn-small"
                        disabled={!world.available}
                        onClick={() => setImportDialog({ source: worldSource(world), targetKind: 'server' })}
                        data-testid={`world-import-server-${world.id}`}
                      >
                        导入到服务端…
                      </button>
                      <button
                        className={`btn btn-small ${world.sourceRunning ? 'btn-ghost-danger' : 'btn-primary'}`}
                        disabled={!world.available}
                        onClick={() => setBackupTarget(world)}
                        data-testid={`world-backup-${world.id}`}
                        title={world.sourceRunning ? '来源正在运行中：点击后将提示风险并需强制确认' : '把世界复制备份到资源库（world-backups/），记录种子与体积'}
                      >
                        备份…
                      </button>
                      <button className="btn btn-small btn-ghost-danger" onClick={() => void removeRecord(world)} title="只移除世界路径记录，不删除任何世界文件或备份">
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

      <div className="backup-section" data-testid="world-backups-section">
        <div className="worlds-toolbar">
          <div>
            <strong>资源库中的世界备份</strong>{' '}
            <span className="muted small">
              {backups === null ? '' : `（${backups.length} 个，共 ${formatBytes(backupTotalBytes)}）`}备份副本实际保存在资源库 <span className="mono">world-backups/&lt;备份ID&gt;/world</span>；可恢复到任意配置或服务端，删除备份不影响原始世界。
            </span>
          </div>
        </div>
        {backups === null ? (
          <Spinner label="读取世界备份…" />
        ) : backups.length === 0 ? (
          <div className="muted small">还没有世界备份。在上方世界记录行点击“备份…”即可把世界副本保存到资源库。</div>
        ) : filteredBackups.length === 0 ? (
          <div className="muted small">没有匹配搜索条件的“世界备份”。</div>
        ) : (
          <div className="table-wrap">
            <table className="table" data-testid="world-backups-table">
              <thead>
                <tr>
                  <th>备份</th>
                  <th style={{ width: 200 }}>来源</th>
                  <th style={{ width: 130 }}>种子</th>
                  <th style={{ width: 110 }}>体积</th>
                  <th style={{ width: 150 }}>创建时间</th>
                  <th style={{ width: 270 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredBackups.map((backup) => (
                  <tr key={backup.id} data-testid={`world-backup-row-${backup.id}`}>
                    <td>
                      <div className="table-title">{backup.name}</div>
                      <div className="table-sub">
                        <span className="mono">{backup.id}</span>
                        {backup.mcVersion ? ` · MC ${backup.mcVersion}` : ''}
                        {backup.loaderType ? ` · ${loaderTypeLabel(backup.loaderType)}` : ''}
                        {backup.available ? '' : ' · 备份文件缺失'}
                      </div>
                    </td>
                    <td>
                      <Badge tone={backup.sourceKind === 'server' ? 'purple' : 'blue'}>{backup.sourceKind === 'server' ? '服务端' : '配置'}</Badge>{' '}
                      <span className="small">{backup.sourceName ?? backup.sourceId}</span>
                      {backup.forcedWhileRunning ? (
                        <div>
                          <Badge tone="amber" title="备份时来源正在运行，副本可能包含写入中的不完整数据">运行中强制备份</Badge>
                        </div>
                      ) : null}
                    </td>
                    <td>
                      <div className="inline-row">
                        <span className="mono small world-seed" title="备份记录的世界种子（手动种子优先于 level.dat 读取）">
                          {backup.seed ?? '未知'}
                        </span>
                        {backup.seedManual ? (
                          <Badge tone="blue" title="种子来自用户手动输入">
                            手动
                          </Badge>
                        ) : null}
                      </div>
                    </td>
                    <td>
                      {formatBytes(backup.sizeBytes)}
                      <div className="table-sub">{backup.files} 个文件</div>
                    </td>
                    <td>{formatTime(backup.createdAt)}</td>
                    <td>
                      <div className="inline-row">
                        <button
                          className="btn btn-small"
                          disabled={!backup.available}
                          onClick={() => setImportDialog({ source: backupSource(backup), targetKind: 'profile' })}
                          data-testid={`world-backup-import-profile-${backup.id}`}
                        >
                          恢复到配置…
                        </button>
                        <button
                          className="btn btn-small"
                          disabled={!backup.available}
                          onClick={() => setImportDialog({ source: backupSource(backup), targetKind: 'server' })}
                          data-testid={`world-backup-import-server-${backup.id}`}
                        >
                          恢复到服务端…
                        </button>
                        <button
                          className="btn btn-small btn-ghost-danger"
                          onClick={() => setDeleteBackupTarget(backup)}
                          data-testid={`world-backup-delete-${backup.id}`}
                        >
                          删除备份
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {backupTarget ? (
        <WorldBackupDialog
          world={backupTarget}
          progressMap={progressMap}
          onClose={() => setBackupTarget(null)}
          onDone={async (backup) => {
            setBackupTarget(null);
            toast.success(
              `已备份世界「${backup.name}」到资源库（种子 ${backup.seed ?? '未知'}，体积 ${formatBytes(backup.sizeBytes)}，${backup.files} 个文件${backup.forcedWhileRunning ? '，运行中强制备份' : ''}）`,
            );
            await reloadBackups();
            await reloadWorlds();
          }}
        />
      ) : null}

      {seedTarget ? (
        <SeedDialog
          world={seedTarget}
          onClose={() => setSeedTarget(null)}
          onDone={async (view, cleared) => {
            setSeedTarget(null);
            toast.success(
              cleared
                ? `已清除世界「${view.name}」的手动种子，当前生效种子：${view.seed ?? '未知'}`
                : `已为世界「${view.name}」设置手动种子：${view.seed}`,
            );
            await reloadWorlds();
          }}
        />
      ) : null}

      {importDialog ? (
        <WorldImportDialog
          source={importDialog.source}
          targetKind={importDialog.targetKind}
          progressMap={progressMap}
          onClose={() => setImportDialog(null)}
          onDone={async (result, targetLabel) => {
            setImportDialog(null);
            const verb = importDialog.source.kind === 'backup' ? '恢复备份' : '复制世界';
            toast.success(`已${verb}「${result.worldName}」到 ${targetLabel}：${result.targetPath}（${result.files} 个文件，${formatBytes(result.bytes)}）`);
            await reloadWorlds();
          }}
        />
      ) : null}

      {deleteBackupTarget ? (
        <ConfirmDialog
          title={`删除世界备份：${deleteBackupTarget.name}`}
          cancelLabel="取消"
          confirmLabel="确认删除备份"
          danger
          busy={deletingBackup}
          onCancel={() => setDeleteBackupTarget(null)}
          onConfirm={() => void confirmDeleteBackup()}
          message={
            <div className="form-grid">
              <div className="banner banner-warn">
                将从资源库永久删除该备份副本（种子 {deleteBackupTarget.seed ?? '未知'}，{formatBytes(deleteBackupTarget.sizeBytes)}）：
                <div className="mono small">{deleteBackupTarget.backupPath}</div>
              </div>
              <div className="muted small">原始世界（配置实例或服务端目录）不受影响；此操作不可撤销。</div>
            </div>
          }
        />
      ) : null}
    </div>
  );
}

function WorldBackupDialog({
  world,
  progressMap,
  onClose,
  onDone,
}: {
  world: WorldView;
  progressMap: Record<string, JobProgress>;
  onClose: () => void;
  onDone: (backup: WorldBackupView) => Promise<void>;
}) {
  const toast = useToast();
  const [runningWarning, setRunningWarning] = useState(world.sourceRunning);
  const [forceChecked, setForceChecked] = useState(false);
  const [manualSeed, setManualSeed] = useState(world.manualSeed ?? '');
  const [busy, setBusy] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const progress = jobId ? progressMap[jobId] : null;
  const seedMissing = world.seed === null || world.seed === undefined || world.seed === '';

  const submit = async () => {
    if (runningWarning && !forceChecked) return;
    const id = `world-backup-${newJobId()}`;
    setJobId(id);
    setBusy(true);
    try {
      const backup = await call<WorldBackupView>('worlds.backup', {
        worldId: world.id,
        allowRunning: runningWarning && forceChecked,
        ...(manualSeed.trim() ? { manualSeed: manualSeed.trim() } : {}),
        jobId: id,
      });
      await onDone(backup);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'WORLD_SOURCE_RUNNING') {
        setRunningWarning(true);
        setForceChecked(false);
      }
      toast.error(error, '备份世界失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`备份世界到资源库：${world.name}`}
      width={620}
      onClose={busy ? () => undefined : onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            className={`btn ${runningWarning ? 'btn-danger' : 'btn-primary'}`}
            onClick={() => void submit()}
            disabled={busy || (runningWarning && !forceChecked)}
            data-testid="world-backup-submit"
          >
            {busy ? '正在备份世界…' : runningWarning ? '强制备份（来源运行中）' : '开始备份'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div className="import-meta">
          <div>
            <span className="kv-label">来源</span> {world.sourceLabel}（{world.sourceKind === 'profile' ? '配置' : '服务端'} {world.sourceId}）
            {world.mcVersion ? ` · MC ${world.mcVersion}` : ''}
          </div>
          <div>
            <span className="kv-label">世界种子</span>{' '}
            <span className="mono">
              {seedMissing
                ? manualSeed.trim() || '未知（无法读取 level.dat）'
                : `${world.seed}${world.manualSeed !== undefined ? '（手动）' : ''}`}
            </span>
          </div>
          <div>
            <span className="kv-label">世界目录</span> <span className="mono small">{world.resolvedPath ?? world.lastPath ?? '（不可用）'}</span>
          </div>
          <div>
            <span className="kv-label">备份位置</span> 资源库 <span className="mono">world-backups/&lt;备份ID&gt;/world</span>（实际复制副本，体积与种子在完成时统计）
          </div>
        </div>
        {seedMissing ? (
          <>
            <div className="banner banner-warn" data-testid="world-backup-seed-missing">
              无法从 level.dat 读取世界种子（该文件可能未包含 Seed / WorldGenSettings.seed 字段，或解析失败）。可以手动输入世界种子后再备份（会同时保存为该世界记录的手动种子）；留空则备份的种子标记为“未知”。
            </div>
            <label className="field">
              <span className="field-label">手动输入世界种子（可选）</span>
              <input
                className="input"
                value={manualSeed}
                onChange={(e) => setManualSeed(e.target.value)}
                placeholder="例如 -648181671033107903"
                disabled={busy}
                data-testid="world-backup-manual-seed"
              />
              <span className="field-hint">种子为 64 位整数（可带负号）；填写后将优先于 level.dat 自动读取，并用于本次备份的种子标注。</span>
            </label>
          </>
        ) : null}
        {runningWarning ? (
          <>
            <div className="banner banner-warn" data-testid="world-backup-running-warning">
              <strong>来源{world.sourceLabel}正在运行中。</strong>
              运行中的世界可能仍在写入，备份可能不完整或损坏（区域文件/会话锁不一致）。强烈建议先关闭该配置的游戏或服务端再备份。
            </div>
            <label className="checkbox-line">
              <input
                type="checkbox"
                checked={forceChecked}
                onChange={(e) => setForceChecked(e.target.checked)}
                disabled={busy}
                data-testid="world-backup-force-checkbox"
              />
              <span>
                我已了解风险：来源仍在运行，备份可能不完整/损坏，仍然要<strong>强制备份</strong>该世界到资源库。
              </span>
            </label>
          </>
        ) : (
          <div className="muted small">将把整个世界文件夹复制到资源库，完成后会记录世界种子、体积、文件数与创建时间；备份可在“世界备份”列表中恢复到任意配置或服务端。</div>
        )}
        {progress ? <ProgressBar progress={progress} /> : null}
      </div>
    </Modal>
  );
}

function SeedDialog({
  world,
  onClose,
  onDone,
}: {
  world: WorldView;
  onClose: () => void;
  onDone: (view: WorldView, cleared: boolean) => Promise<void>;
}) {
  const toast = useToast();
  const [value, setValue] = useState(world.manualSeed ?? (world.seed ?? ''));
  const [busy, setBusy] = useState(false);
  const autoMissing = world.seed === null || world.seed === undefined || world.seed === '';

  const save = async (seed: string | null) => {
    if (seed !== null && !seed.trim()) {
      toast.error(new Error('请输入世界种子（64 位整数，可带负号）'), '保存种子失败');
      return;
    }
    setBusy(true);
    try {
      const view = await call<WorldView>('worlds.setSeed', { id: world.id, seed: seed === null ? null : seed.trim() });
      await onDone(view, seed === null);
    } catch (error) {
      toast.error(error, '保存手动种子失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`设置世界种子：${world.name}`}
      width={560}
      onClose={busy ? () => undefined : onClose}
      footer={
        <>
          {world.manualSeed !== undefined ? (
            <button className="btn" onClick={() => void save(null)} disabled={busy} data-testid="seed-clear-btn" title="清除手动种子，恢复从 level.dat 自动读取">
              清除手动种子
            </button>
          ) : null}
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={() => void save(value)} disabled={busy} data-testid="seed-save-btn">
            {busy ? '保存中…' : '保存种子'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div className="import-meta">
          <div>
            <span className="kv-label">来源</span> {world.sourceLabel} · MC {world.mcVersion ?? '—'}
          </div>
          <div>
            <span className="kv-label">当前生效种子</span> <span className="mono">{world.seed ?? '未知'}</span>
            {world.manualSeed !== undefined ? '（手动）' : ''}
          </div>
        </div>
        {autoMissing ? (
          <div className="banner banner-warn">
            无法从 level.dat 读取世界种子（该文件可能未包含 Seed / WorldGenSettings.seed 字段，或解析失败）。你可以在下方手动输入世界种子（64 位整数，可带负号）；手动种子会显示在列表与备份记录中，并优先于 level.dat 自动读取。
          </div>
        ) : (
          <div className="muted small">手动输入的世界种子将优先于从 level.dat 自动读取的种子（用于列表显示与备份标注）；可随时点击“清除手动种子”恢复自动读取。</div>
        )}
        <label className="field">
          <span className="field-label">世界种子（64 位整数，可带负号）</span>
          <input
            className="input"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="例如 -648181671033107903"
            disabled={busy}
            autoFocus
            data-testid="seed-input"
            onKeyDown={(e) => {
              if (e.key === 'Enter') void save(value);
            }}
          />
          <span className="field-hint">仅接受 64 位有符号整数（-9223372036854775808 到 9223372036854775807）；文本种子请先转换为数字种子。</span>
        </label>
      </div>
    </Modal>
  );
}

function WorldImportDialog({
  source,
  targetKind,
  progressMap,
  onClose,
  onDone,
}: {
  source: ImportSource;
  targetKind: 'profile' | 'server';
  progressMap: Record<string, JobProgress>;
  onClose: () => void;
  onDone: (result: WorldImportResult, targetLabel: string) => Promise<void>;
}) {
  const toast = useToast();
  const [targets, setTargets] = useState<{ id: string; label: string }[] | null>(null);
  const [targetId, setTargetId] = useState('');
  const [targetName, setTargetName] = useState(source.name);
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
      let result: WorldImportResult;
      if (source.kind === 'backup') {
        result =
          targetKind === 'profile'
            ? await call<WorldImportResult>('worlds.restoreBackupProfile', {
                backupId: source.id,
                profileId: targetId,
                targetName: targetName.trim() || source.name,
                overwrite,
                jobId: id,
              })
            : await call<WorldImportResult>('worlds.restoreBackupServer', { backupId: source.id, serverId: targetId, overwrite, jobId: id });
      } else {
        result =
          targetKind === 'profile'
            ? await call<WorldImportResult>('worlds.importProfile', {
                worldId: source.id,
                profileId: targetId,
                targetName: targetName.trim() || source.name,
                overwrite,
                jobId: id,
              })
            : await call<WorldImportResult>('worlds.importServer', { worldId: source.id, serverId: targetId, overwrite, jobId: id });
      }
      const targetLabel = targetKind === 'profile' ? `配置 ${targetId}` : `服务端 ${targetId}`;
      await onDone(result, targetLabel);
    } catch (error) {
      toast.error(error, source.kind === 'backup' ? '恢复世界备份失败' : '导入世界失败');
    } finally {
      setBusy(false);
    }
  };

  const isBackup = source.kind === 'backup';

  return (
    <Modal
      title={`${isBackup ? '恢复世界备份' : '导入世界'}：${source.name}`}
      width={620}
      onClose={busy ? () => undefined : onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={() => void submit()} disabled={busy || !targetId} data-testid="world-import-submit">
            {busy ? (isBackup ? '正在恢复备份…' : '正在复制世界…') : targetKind === 'profile' ? (isBackup ? '恢复到配置' : '复制到配置') : isBackup ? '恢复到服务端' : '复制到服务端'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div className="muted small">
          来源：{source.sourceLabel} · <span className="mono">{source.sourcePath}</span>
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
        <div className="muted small">
          {isBackup ? '备份副本保存在资源库中，恢复时由目标配置/服务端发起复制。' : '资源库只记录世界路径引用；点击复制后才由目标配置/服务端发起文件复制。'}
          正在运行的来源或目标游戏/服务端需先关闭。
        </div>
      </div>
    </Modal>
  );
}
