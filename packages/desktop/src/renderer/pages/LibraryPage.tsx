import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ImportInspection, ImportKind, JobProgress, RebuildResultDTO } from '../../shared/api';
import type { LibraryStats } from '@lumen/core';
import { call, formatBytes, formatTime, modSideLabel, modSideTone, newJobId, shortHash } from '../lib';
import { Badge, ProgressBar, Spinner, useToast } from '../ui';
import { WorldsPanel } from './WorldsSection';

const KIND_LABELS: Record<string, string> = {
  client: '游戏本体',
  library: '依赖库',
  loader_library: '加载器库',
  asset: '游戏资源',
  asset_index: '资源索引',
  version_json: '版本 JSON',
  effective_version: '生效版本 JSON',
  loader_profile: '加载器配置',
  log_config: '日志配置',
  mod: '模组',
  resourcepack: '资源包',
  server: '服务端',
  other: '其它（孤儿对象）',
};

const PAGE_SIZE = 200;

export function LibraryPage({ progressMap }: { progressMap: Record<string, JobProgress> }) {
  const toast = useToast();
  const [stats, setStats] = useState<LibraryStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [rebuilding, setRebuilding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [onlyShared, setOnlyShared] = useState(false);
  const [onlyCorrupt, setOnlyCorrupt] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setStats(await call<LibraryStats>('library.stats'));
    } catch (error) {
      toast.error(error, '读取资源库失败');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const importLocalFile = async () => {
    setImporting(true);
    try {
      const filePath = await call<string | null>('dialog.pickFile', {
        title: '导入本地模组或资源包到资源库',
        filters: [
          { name: '模组 / 资源包', extensions: ['jar', 'zip', 'mcpack'] },
          { name: '所有文件', extensions: ['*'] },
        ],
      });
      if (!filePath) return;
      const result = await call<{ hash: string; kind: ImportKind; filename: string; inspection: ImportInspection }>('library.importFile', { filePath });
      const kindLabel = result.kind === 'mod' ? '模组' : '资源包';
      const sideLabel = result.kind === 'mod' ? ` · ${modSideLabel(result.inspection.side)}` : '';
      toast.success(`已导入资源库：${result.filename}（${kindLabel}${sideLabel}，${formatBytes(result.inspection.size)}）`);
      await load();
    } catch (error) {
      toast.error(error, '导入本地文件到资源库失败');
    } finally {
      setImporting(false);
    }
  };

  const rebuild = async () => {
    const id = `rebuild-${newJobId()}`;
    setJobId(id);
    setRebuilding(true);
    try {
      const result = await call<RebuildResultDTO>('library.rebuild', { jobId: id });
      toast.push({
        kind: 'success',
        message: `重建索引完成：扫描 ${result.scanned} 个对象（${formatBytes(result.totalBytes)}），新增 ${result.added}，更新 ${result.updated}，校验损坏 ${result.corrupted.length}`,
        suggestion: result.corrupted.length > 0 ? '损坏对象已标记为“损坏”，但不会被自动删除。' : undefined,
      });
      await load();
    } catch (error) {
      toast.error(error, '重建索引失败');
    } finally {
      setRebuilding(false);
      setJobId(null);
    }
  };

  const kinds = useMemo(() => {
    const set = new Set<string>();
    for (const entry of stats?.entries ?? []) set.add(entry.kind);
    return [...set].sort();
  }, [stats]);

  const filtered = useMemo(() => {
    const list = stats?.entries ?? [];
    const q = query.trim().toLowerCase();
    return list.filter((entry) => {
      if (kindFilter !== 'all' && entry.kind !== kindFilter) return false;
      if (onlyShared && entry.usageCount < 2) return false;
      if (onlyCorrupt && entry.verified !== false) return false;
      if (q) {
        const haystack = `${entry.name ?? ''} ${entry.hash} ${entry.kind} ${entry.source ?? ''}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [stats, kindFilter, query, onlyShared, onlyCorrupt]);

  const progress = jobId ? progressMap[jobId] : undefined;

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>资源库</h1>
          <p className="page-sub">按内容寻址存储全部不可变对象（游戏本体、依赖库、资源、模组、资源包、服务端）。资源库永远不会被自动清理。</p>
        </div>
        <div className="inline-row">
          <button className="btn" onClick={() => void importLocalFile()} disabled={importing} data-testid="library-import-btn" title="把本地模组/资源包保存到资源库（不立即关联 Profile），之后可在配置或服务端中从资源库导入">
            {importing ? '导入中…' : '导入本地文件到资源库…'}
          </button>
          <button className="btn btn-primary" onClick={() => void rebuild()} disabled={rebuilding} data-testid="rebuild-index-btn">
            {rebuilding ? '重建中…' : '重建索引'}
          </button>
        </div>
      </header>

      <div className="banner banner-info">
        引用计数在每次 Profile 变更或启动时重新扫描计算，仅用于展示“该资源被 N 个 Profile 使用”；<strong>不会</strong>据此自动删除文件或回收磁盘。“重建索引”只修复索引与展示计数，也不执行自动清理。
      </div>

      {progress ? <div className="card"><ProgressBar progress={progress} /></div> : null}

      <div className="stat-grid">
        <div className="card stat-card">
          <div className="stat-value" data-testid="library-object-count">{stats ? stats.totalObjects.toLocaleString() : '—'}</div>
          <div className="stat-label">对象总数</div>
        </div>
        <div className="card stat-card">
          <div className="stat-value">{stats ? formatBytes(stats.totalBytes) : '—'}</div>
          <div className="stat-label">占用空间</div>
        </div>
        <div className="card stat-card">
          <div className="stat-value">{stats ? stats.usedObjects.toLocaleString() : '—'}</div>
          <div className="stat-label">被 Profile 引用</div>
        </div>
        <div className="card stat-card">
          <div className="stat-value stat-value-small">{stats ? formatTime(stats.usageComputedAt) : '—'}</div>
          <div className="stat-label">计数计算时间</div>
        </div>
      </div>

      <div className="card">
        <div className="filter-row">
          <select
            className="select"
            data-testid="library-kind-filter"
            value={kindFilter}
            onChange={(e) => { setKindFilter(e.target.value); setVisibleCount(PAGE_SIZE); }}
          >
            <option value="all">全部类型</option>
            {kinds.map((kind) => (
              <option key={kind} value={kind}>
                {KIND_LABELS[kind] ?? kind}
              </option>
            ))}
            <option value="world">世界</option>
          </select>
          <input
            className="input grow"
            placeholder={kindFilter === 'world' ? '搜索世界名称、来源、种子或路径…' : '搜索名称、哈希或来源…'}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setVisibleCount(PAGE_SIZE);
            }}
            data-testid="library-search"
          />
          {kindFilter !== 'world' ? (
            <>
              <label className="radio-line">
                <input type="checkbox" checked={onlyShared} onChange={(e) => setOnlyShared(e.target.checked)} />
                <span>仅显示被多个 Profile 使用</span>
              </label>
              <label className="radio-line">
                <input type="checkbox" checked={onlyCorrupt} onChange={(e) => setOnlyCorrupt(e.target.checked)} />
                <span>仅显示校验异常</span>
              </label>
            </>
          ) : null}
        </div>
        {kindFilter === 'world' ? (
          <WorldsPanel progressMap={progressMap} query={query} />
        ) : loading && !stats ? (
          <Spinner label="加载资源库…" />
        ) : filtered.length === 0 ? (
          <div className="muted small">没有符合条件的资源对象。</div>
        ) : (
          <>
            <div className="table-wrap">
              <table className="table" data-testid="library-table">
                <thead>
                  <tr>
                    <th style={{ width: 110 }}>类型</th>
                    <th>名称 / 文件</th>
                    <th style={{ width: 150 }}>哈希</th>
                    <th style={{ width: 90 }}>大小</th>
                    <th style={{ width: 170 }}>使用情况</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.slice(0, visibleCount).map((entry) => (
                    <tr key={entry.hash}>
                      <td>
                        <Badge tone={entry.kind === 'other' ? 'amber' : entry.kind === 'server' ? 'purple' : entry.kind === 'mod' || entry.kind === 'resourcepack' ? 'green' : 'default'}>
                          {KIND_LABELS[entry.kind] ?? entry.kind}
                        </Badge>
                        {entry.kind === 'mod' ? (
                          <Badge tone={modSideTone(entry.side)} title="模组适用侧：仅客户端 / 仅服务端 / 双端 / 未知">
                            {modSideLabel(entry.side)}
                          </Badge>
                        ) : null}
                        {entry.verified === false ? <Badge tone="red" title="文件名与内容哈希不一致">损坏</Badge> : null}
                      </td>
                      <td>
                        <div className="table-title" title={entry.name ?? ''}>
                          {entry.name ?? '（未命名对象）'}
                        </div>
                        <div className="table-sub mono" title={entry.hash}>
                          {entry.hash.slice(0, 16)}…{entry.source ? ` · ${entry.source}` : ''}
                          {entry.kind === 'mod' && (entry.modId || entry.version)
                            ? ` · ${[entry.modId, entry.version].filter(Boolean).join(' ')}`
                            : ''}
                        </div>
                      </td>
                      <td className="mono" title={entry.hash}>
                        {shortHash(entry.hash, 10)}
                      </td>
                      <td>{formatBytes(entry.size)}</td>
                      <td>
                        {entry.usageCount > 0 ? (
                          <span title={`使用中的 Profile：${entry.profiles.map((p) => p.name).join('、')}`}>
                            <Badge tone={entry.usageCount > 1 ? 'green' : 'blue'}>被 {entry.usageCount} 个 Profile 使用</Badge>
                            {entry.usageCount > 1 ? <div className="table-sub">{entry.profiles.map((p) => p.name).join('、')}</div> : null}
                          </span>
                        ) : (
                          <span className="muted small">未被引用</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="table-footer">
              <span className="muted small">
                显示 {Math.min(visibleCount, filtered.length)} / {filtered.length} 条（共 {stats?.totalObjects ?? 0} 个对象）
              </span>
              {visibleCount < filtered.length ? (
                <button className="btn btn-small" onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}>
                  加载更多
                </button>
              ) : null}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
