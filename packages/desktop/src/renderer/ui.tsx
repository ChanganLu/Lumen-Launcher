import { createContext, useContext, type ReactNode } from 'react';
import type { JobProgress } from '../shared/api';
import { errorText } from './lib';

// ------------------------------ Toast ------------------------------

export interface ToastItem {
  id: number;
  kind: 'success' | 'error' | 'warning' | 'info';
  message: string;
  suggestion?: string;
}

export interface ToastApi {
  push: (toast: Omit<ToastItem, 'id'>) => void;
  success: (message: string) => void;
  error: (error: unknown, prefix?: string) => void;
  info: (message: string) => void;
}

export const ToastContext = createContext<ToastApi>({
  push: () => undefined,
  success: () => undefined,
  error: () => undefined,
  info: () => undefined,
});

export function useToast(): ToastApi {
  return useContext(ToastContext);
}

export function makeToastApi(push: (toast: Omit<ToastItem, 'id'>) => void): ToastApi {
  return {
    push,
    success: (message) => push({ kind: 'success', message }),
    info: (message) => push({ kind: 'info', message }),
    error: (error, prefix) => {
      const { message, suggestion } = errorText(error);
      push({ kind: 'error', message: prefix ? `${prefix}：${message}` : message, suggestion });
    },
  };
}

export function ToastStack({ toasts, onDismiss }: { toasts: ToastItem[]; onDismiss: (id: number) => void }) {
  return (
    <div className="toast-stack" role="status">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast toast-${toast.kind}`}>
          <div className="toast-body">
            <div className="toast-message">{toast.message}</div>
            {toast.suggestion ? <div className="toast-suggestion">建议：{toast.suggestion}</div> : null}
          </div>
          <button className="toast-close" onClick={() => onDismiss(toast.id)} aria-label="关闭提示">
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

// ------------------------------ Modal ------------------------------

export function Modal({
  title,
  children,
  footer,
  onClose,
  width = 560,
  className = '',
}: {
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  width?: number;
  className?: string;
}) {
  return (
    <div className="modal-backdrop" onMouseDown={(e) => (e.target === e.currentTarget ? onClose() : undefined)}>
      <div className={`modal ${className}`} style={{ width }} role="dialog" aria-modal="true">
        <div className="modal-header">
          <div className="modal-title">{title}</div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-footer">{footer}</div> : null}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  title,
  message,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: {
  title: ReactNode;
  message: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal
      title={title}
      onClose={onCancel}
      width={480}
      footer={
        <>
          <button className="btn" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </button>
          <button className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm} disabled={busy}>
            {busy ? '处理中…' : confirmLabel}
          </button>
        </>
      }
    >
      <div className="confirm-message">{message}</div>
    </Modal>
  );
}

// ------------------------------ 基础控件 ------------------------------

export function Badge({ tone = 'default', children, title }: { tone?: 'default' | 'green' | 'blue' | 'amber' | 'red' | 'purple'; children: ReactNode; title?: string }) {
  return (
    <span className={`badge badge-${tone}`} title={title}>
      {children}
    </span>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <span className="spinner-wrap">
      <span className="spinner" />
      {label ? <span>{label}</span> : null}
    </span>
  );
}

export function ProgressBar({ progress }: { progress?: JobProgress }) {
  if (!progress) return null;
  let percent: number | null = null;
  if (progress.total && progress.total > 0 && progress.done !== undefined) {
    percent = (progress.done / progress.total) * 100;
  }
  if (progress.bytesTotal && progress.bytesTotal > 0 && progress.bytesDone !== undefined) {
    const bytesPercent = (progress.bytesDone / progress.bytesTotal) * 100;
    percent = percent === null ? bytesPercent : Math.max(percent, Math.min(100, bytesPercent));
  }
  const width = percent === null ? (progress.phase === 'done' ? 100 : 15) : Math.max(2, Math.min(100, percent));
  const indeterminate = percent === null && progress.phase !== 'done';
  return (
    <div className="progress-block">
      <div className="progress-label">
        <span>
          <span className="progress-phase">[{progress.phase}]</span> {progress.label}
        </span>
        <span className="progress-meta">
          {progress.done !== undefined && progress.total !== undefined ? `${progress.done}/${progress.total}` : ''}
          {progress.bytesTotal && progress.bytesTotal > 0 && progress.bytesDone !== undefined
            ? ` · ${Math.min(100, Math.round((progress.bytesDone / progress.bytesTotal) * 100))}% · ${(progress.bytesDone / 1048576).toFixed(1)}/${(progress.bytesTotal / 1048576).toFixed(1)} MB`
            : ''}
        </span>
      </div>
      <div className={`progress-track ${indeterminate ? 'indeterminate' : ''}`}>
        <div className="progress-fill" style={{ width: `${width}%` }} />
      </div>
    </div>
  );
}

export function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="empty-state">
      <div className="empty-title">{title}</div>
      {hint ? <div className="empty-hint">{hint}</div> : null}
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}

export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}
