import { useState } from 'react';
import type { ImportInspection } from '../shared/api';
import { formatBytes, shortHash } from './lib';
import { Badge, Modal } from './ui';

export function LocalImportDialog({
  targetLabel,
  inspection,
  onCancel,
  onConfirm,
}: {
  targetLabel: string;
  inspection: ImportInspection;
  onCancel: () => void;
  onConfirm: (force: boolean) => Promise<void>;
}) {
  const [forceChecked, setForceChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const i = inspection;

  const confirm = async () => {
    setBusy(true);
    try {
      await onConfirm(!i.compatible && forceChecked);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={i.compatible ? '从本地文件导入' : '本地文件版本检查：不兼容'}
      onClose={busy ? () => undefined : onCancel}
      width={620}
      footer={
        <>
          <button className="btn" onClick={onCancel} disabled={busy}>
            取消
          </button>
          {i.compatible ? (
            <button className="btn btn-primary" onClick={() => void confirm()} disabled={busy} data-testid="import-local-confirm">
              {busy ? '正在导入…' : '导入'}
            </button>
          ) : (
            <button className="btn btn-danger" onClick={() => void confirm()} disabled={busy || !forceChecked} data-testid="import-local-force-confirm">
              {busy ? '正在导入…' : '强制导入'}
            </button>
          )}
        </>
      }
    >
      <div className="form-grid" data-testid="import-inspection-dialog">
        <div className="import-file-line">
          <span className="mono">{i.filename}</span>
          <Badge tone="purple">{i.kind === 'mod' ? '模组' : '资源包'}</Badge>
          <span className="muted small">
            {formatBytes(i.size)} · sha1 {shortHash(i.sha1, 12)}
          </span>
        </div>
        <div className="import-meta">
          <div>
            <span className="kv-label">目标配置</span> <span>{targetLabel}</span>
          </div>
          <div>
            <span className="kv-label">识别格式</span> <span>{i.format}</span>
            {i.modId ? (
              <>
                {' '}
                · <span className="kv-label">modId</span> <span className="mono">{i.modId}</span>
              </>
            ) : null}
            {i.version ? (
              <>
                {' '}
                · <span className="kv-label">版本</span> <span>{i.version}</span>
              </>
            ) : null}
          </div>
          {i.mcConstraint ? (
            <div>
              <span className="kv-label">声明的 Minecraft 版本约束</span> <span className="mono">{i.mcConstraint}</span>
            </div>
          ) : null}
          {i.loaderConstraint ? (
            <div>
              <span className="kv-label">声明的加载器版本约束</span> <span className="mono">{i.loaderConstraint}</span>
            </div>
          ) : null}
          {i.packFormat !== undefined ? (
            <div>
              <span className="kv-label">资源包格式</span> <span>{i.packFormat}</span>
              {i.supportedFormats ? (
                <span className="muted small">
                  {' '}
                  （支持 {i.supportedFormats.min}
                  {i.supportedFormats.min !== i.supportedFormats.max ? `–${i.supportedFormats.max}` : ''}）
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
        {i.notes.length > 0 ? (
          <div className="banner banner-info">
            {i.notes.map((note, index) => (
              <div key={index}>提示：{note}</div>
            ))}
          </div>
        ) : null}
        {i.compatible ? (
          <div className="banner banner-ok" data-testid="import-compatible-banner">
            版本检查通过：该文件与当前{targetLabel}匹配，可以导入。文件本体将保存到内容寻址资源库，启动/运行时复制到实例或服务端目录。
          </div>
        ) : (
          <>
            <div className="banner banner-warn" data-testid="import-incompatible-banner">
              <div>版本检查未通过：该文件与当前{targetLabel}不兼容。</div>
              <ul className="import-reasons">
                {i.reasons.length > 0 ? i.reasons.map((reason, index) => <li key={index}>{reason}</li>) : <li>文件与当前配置不匹配</li>}
              </ul>
            </div>
            <label className="checkbox-line">
              <input type="checkbox" checked={forceChecked} onChange={(e) => setForceChecked(e.target.checked)} data-testid="import-force-checkbox" />
              <span>
                我已了解上述不兼容原因，仍然<b>强制导入</b>。启动时若确实不匹配，将由游戏/加载器报错，届时请移除或更换该文件。
              </span>
            </label>
          </>
        )}
      </div>
    </Modal>
  );
}
