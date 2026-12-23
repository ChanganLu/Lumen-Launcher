import { useEffect, useMemo, useState } from 'react';
import type { ImportKind, LibraryFileCandidate } from '../shared/api';
import { call, formatBytes, formatTime, modSideLabel, modSideTone, shortHash } from './lib';
import { Badge, Modal, Spinner } from './ui';

export function LibraryPickerDialog({
  kind,
  title,
  onPick,
  onClose,
}: {
  kind: ImportKind;
  title?: string;
  onPick: (hash: string) => Promise<void> | void;
  onClose: () => void;
}) {
  const [files, setFiles] = useState<LibraryFileCandidate[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [busyHash, setBusyHash] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    call<LibraryFileCandidate[]>('library.files', { kind })
      .then((list) => {
        if (!cancelled) setFiles(list);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setFiles([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [kind]);

  const filtered = useMemo(() => {
    const list = files ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((file) =>
      `${file.name ?? ''} ${file.modId ?? ''} ${file.version ?? ''} ${file.hash} ${file.source ?? ''}`.toLowerCase().includes(q),
    );
  }, [files, query]);

  const pick = async (hash: string) => {
    setBusyHash(hash);
    try {
      await onPick(hash);
    } finally {
      setBusyHash(null);
    }
  };

  return (
    <Modal
      title={title ?? (kind === 'mod' ? '从资源库选择模组' : '从资源库选择资源包')}
      width={740}
      onClose={busyHash ? () => undefined : onClose}
      footer={
        <button className="btn" onClick={onClose} disabled={busyHash !== null}>
          取消
        </button>
      }
    >
      <div className="form-grid">
        <div className="muted small">
          资源库按内容哈希保存已经下载或导入过的文件（同一文件可被多个 Profile / 服务端复用）。选择后会先做版本、加载器与适用侧检查；不兼容时可确认强制导入。
        </div>
        <input
          className="input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索文件名、modId、版本或哈希…"
          autoFocus
          data-testid="library-picker-search"
        />
        {error ? <div className="banner banner-warn">读取资源库失败：{error}</div> : null}
        {files === null ? (
          <Spinner label="读取资源库…" />
        ) : filtered.length === 0 ? (
          <div className="muted small">
            {files.length === 0
              ? `资源库中还没有${kind === 'mod' ? '模组' : '资源包'}对象。可以先在“资源库”页导入本地文件，或在配置/服务端中从本地文件导入一次，之后即可在这里复用。`
              : '没有匹配的资源库对象。'}
          </div>
        ) : (
          <div className="req-list" data-testid="library-picker-list">
            {filtered.map((file) => (
              <div className="req-row" key={file.hash} data-testid={`library-pick-${file.hash.slice(0, 12)}`}>
                <div className="req-main">
                  <div className="req-title-line">
                    <span className="req-title">{file.name ?? `（未命名对象 ${file.hash.slice(0, 12)}）`}</span>
                    {file.modId ? (
                      <span className="req-slug">
                        {file.modId}
                        {file.version ? ` @ ${file.version}` : ''}
                      </span>
                    ) : null}
                    {kind === 'mod' ? <Badge tone={modSideTone(file.side)}>{modSideLabel(file.side)}</Badge> : null}
                    {file.verified === false ? <Badge tone="red">损坏</Badge> : null}
                  </div>
                  <div className="req-status">
                    <span className="muted small">
                      {formatBytes(file.size)} · 来源 {file.source ?? '未知'} · {formatTime(file.addedAt)} · <span className="mono">{shortHash(file.hash, 16)}</span>
                    </span>
                  </div>
                </div>
                <div className="req-actions">
                  <button
                    className="btn btn-small btn-primary"
                    onClick={() => void pick(file.hash)}
                    disabled={busyHash !== null}
                    data-testid={`library-pick-btn-${file.hash.slice(0, 12)}`}
                  >
                    {busyHash === file.hash ? '检查中…' : '检查并导入'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
