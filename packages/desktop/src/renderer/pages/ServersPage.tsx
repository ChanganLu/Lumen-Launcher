import { useCallback, useEffect, useState } from 'react';
import type { JobProgress, ServerBuildSummary, ServerDetails, ServerType } from '../../shared/api';
import { call, formatBytes, formatTime, newJobId, shortHash } from '../lib';
import { Badge, Modal, ProgressBar, Spinner, useToast } from '../ui';

const SERVER_TYPE_LABELS: Record<string, string> = { paper: 'Paper', purpur: 'Purpur', vanilla: 'Vanilla 原版' };
const EULA_URL = 'https://aka.ms/MinecraftEULA';

export function ServersPage({ progressMap }: { progressMap: Record<string, JobProgress> }) {
  const toast = useToast();
  const [servers, setServers] = useState<ServerDetails[] | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [eulaTarget, setEulaTarget] = useState<ServerDetails | null>(null);
  const [expandedCmd, setExpandedCmd] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setServers(await call<ServerDetails[]>('servers.list'));
    } catch (error) {
      toast.error(error, '读取服务端列表失败');
      setServers([]);
    }
  }, [toast]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const openDir = async (server: ServerDetails) => {
    try {
      await call('shell.openPath', { path: server.dir });
    } catch (error) {
      toast.error(error, '打开目录失败');
    }
  };

  const commandFor = (server: ServerDetails): string => {
    const mem = (server.javaMajor ?? 21) >= 25 ? 4096 : 2048;
    return `java -Xms512M -Xmx${mem}M -jar ${server.jar.filename} nogui`;
  };

  const copyCommand = async (server: ServerDetails) => {
    const command = `cd "${server.dir}" && ${commandFor(server)}`;
    try {
      await navigator.clipboard.writeText(command);
      toast.success('已复制启动命令到剪贴板');
    } catch {
      setExpandedCmd(server.id);
    }
  };

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>服务端</h1>
          <p className="page-sub">服务端实例保存在独立目录（servers/），与客户端实例（instances/）严格分离。下载后校验哈希，并生成 server.properties 与 eula.txt 模板。</p>
        </div>
        <button className="btn btn-primary" onClick={() => setShowCreate(true)} data-testid="new-server-btn">
          + 新建服务端
        </button>
      </header>

      <div className="banner banner-info">
        本启动器<strong>不会</strong>代替你同意 Minecraft EULA：创建时写入的是 <code>eula=false</code> 模板。只有在阅读 <a className="link" onClick={() => void call('shell.openExternal', { url: EULA_URL })}>{EULA_URL}</a> 并显式确认后，才会写入 <code>eula=true</code>。
      </div>

      {servers === null ? (
        <div className="card">
          <Spinner label="加载服务端列表…" />
        </div>
      ) : servers.length === 0 ? (
        <div className="card">
          <div className="empty-state">
            <div className="empty-title">还没有服务端实例</div>
            <div className="empty-hint">支持 Paper（Fill v3 API）、Purpur 与 Vanilla。点击“新建服务端”，选择版本后将自动下载并校验对应服务端 Jar。</div>
          </div>
        </div>
      ) : (
        <div className="server-grid">
          {servers.map((server) => (
            <div className="card server-card" key={server.id} data-testid={`server-card-${server.id}`}>
              <div className="server-head">
                <div>
                  <div className="server-name">{server.name}</div>
                  <div className="server-id mono">{server.id}</div>
                </div>
                <div className="server-badges">
                  <Badge tone="blue">{SERVER_TYPE_LABELS[server.type] ?? server.type}</Badge>
                  <Badge>MC {server.minecraft}</Badge>
                  <Badge>构建 #{server.build}</Badge>
                  {server.eulaState === 'accepted' ? (
                    <Badge tone="green">EULA 已同意</Badge>
                  ) : server.eulaState === 'declined' ? (
                    <Badge tone="amber">EULA 未同意（eula=false）</Badge>
                  ) : (
                    <Badge tone="amber">缺少 eula.txt</Badge>
                  )}
                </div>
              </div>
              <div className="server-meta">
                <div>
                  <span className="kv-label">Jar</span> <span className="mono">{server.jar.filename}</span> · {formatBytes(server.jar.size)} · {server.hashes.algo} {shortHash(server.hashes.primary, 16)}
                </div>
                <div>
                  <span className="kv-label">目录</span> <span className="mono">{server.dir}</span>
                </div>
                <div>
                  <span className="kv-label">Java</span> 需要 Java {server.javaMajor ?? '（请参考对应版本要求）'}+ · 创建于 {formatTime(server.createdAt)}
                  {server.eulaAcceptedAt ? ` · 同意 EULA 于 ${formatTime(server.eulaAcceptedAt)}` : ''}
                </div>
              </div>
              <div className="server-actions">
                <button className="btn btn-small" onClick={() => void openDir(server)}>
                  打开目录
                </button>
                <button className="btn btn-small" onClick={() => void copyCommand(server)}>
                  复制启动命令
                </button>
                {expandedCmd === server.id ? <code className="inline-command">{commandFor(server)}</code> : null}
                {server.eulaState !== 'accepted' ? (
                  <button className="btn btn-small btn-primary" onClick={() => setEulaTarget(server)} data-testid={`accept-eula-${server.id}`}>
                    同意 EULA…
                  </button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      )}

      {showCreate ? (
        <CreateServerDialog
          progressMap={progressMap}
          onClose={() => setShowCreate(false)}
          onCreated={async (server, typeLabel) => {
            setShowCreate(false);
            toast.success(`已创建服务端「${server.name}」（${typeLabel} ${server.minecraft} #${server.build}）。eula.txt 当前为 eula=false，等待你显式确认 EULA。`);
            await reload();
          }}
        />
      ) : null}

      {eulaTarget ? (
        <EulaDialog
          server={eulaTarget}
          onClose={() => setEulaTarget(null)}
          onAccepted={async (server) => {
            setEulaTarget(null);
            toast.success(`已为用户「${server.name}」写入 eula=true`);
            await reload();
          }}
        />
      ) : null}
    </div>
  );
}

function CreateServerDialog({
  progressMap,
  onClose,
  onCreated,
}: {
  progressMap: Record<string, JobProgress>;
  onClose: () => void;
  onCreated: (server: ServerDetails, typeLabel: string) => Promise<void>;
}) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [type, setType] = useState<ServerType>('paper');
  const [versions, setVersions] = useState<string[] | null>(null);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [mcVersion, setMcVersion] = useState('');
  const [builds, setBuilds] = useState<ServerBuildSummary[] | null>(null);
  const [buildsLoading, setBuildsLoading] = useState(false);
  const [build, setBuild] = useState('');
  const [creating, setCreating] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const progress = jobId ? progressMap[jobId] : undefined;

  useEffect(() => {
    let cancelled = false;
    setVersions(null);
    setVersionsError(null);
    setVersionsLoading(true);
    setMcVersion('');
    setBuilds(null);
    setBuild('');
    call<string[]>('servers.versions', { type })
      .then((list) => {
        if (cancelled) return;
        setVersions(list);
        setMcVersion(list[0] ?? '');
      })
      .catch((error) => {
        if (!cancelled) setVersionsError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (!cancelled) setVersionsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [type]);

  useEffect(() => {
    if (!mcVersion || type === 'vanilla') {
      setBuilds(null);
      return;
    }
    let cancelled = false;
    setBuildsLoading(true);
    setBuild('');
    call<ServerBuildSummary[]>('servers.builds', { type, minecraft: mcVersion })
      .then((list) => {
        if (!cancelled) setBuilds(list);
      })
      .catch((error) => {
        if (!cancelled) {
          setBuilds([]);
          toast.error(error, '获取构建列表失败');
        }
      })
      .finally(() => {
        if (!cancelled) setBuildsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [type, mcVersion, toast]);

  const submit = async () => {
    if (!name.trim() || !mcVersion) return;
    const id = `server-${newJobId()}`;
    setJobId(id);
    setCreating(true);
    try {
      const server = await call<ServerDetails>('servers.create', {
        input: { name: name.trim(), type, minecraft: mcVersion, build: build || undefined },
        jobId: id,
      });
      await onCreated(server, SERVER_TYPE_LABELS[type] ?? type);
    } catch (error) {
      toast.error(error, '创建服务端失败');
    } finally {
      setCreating(false);
    }
  };

  return (
    <Modal
      title="新建服务端"
      width={620}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={creating}>
            取消
          </button>
          <button className="btn btn-primary" onClick={() => void submit()} disabled={creating || !name.trim() || !mcVersion} data-testid="create-server-submit">
            {creating ? '正在下载并校验…' : '创建服务端'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <label className="field">
          <span className="field-label">服务端名称</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：朋友的 Paper 服" autoFocus data-testid="server-name-input" />
        </label>
        <div className="form-row-2">
          <label className="field">
            <span className="field-label">服务端类型</span>
            <select className="select" value={type} onChange={(e) => setType(e.target.value as ServerType)} data-testid="server-type-select">
              <option value="paper">Paper（Fill v3 API，校验 SHA256）</option>
              <option value="purpur">Purpur（校验 MD5）</option>
              <option value="vanilla">Vanilla 原版（Mojang，校验 SHA1）</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">Minecraft 版本</span>
            <select className="select" value={mcVersion} onChange={(e) => setMcVersion(e.target.value)} disabled={versionsLoading || !versions} data-testid="server-mc-select">
              {versionsLoading ? <option value="">加载版本列表…</option> : null}
              {(versions ?? []).map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
            {versionsError ? <span className="field-hint field-hint-error">{versionsError}</span> : null}
          </label>
        </div>
        {type !== 'vanilla' ? (
          <label className="field">
            <span className="field-label">构建号</span>
            <select className="select" value={build} onChange={(e) => setBuild(e.target.value)} disabled={buildsLoading || !builds || builds.length === 0} data-testid="server-build-select">
              <option value="">
                最新{builds && builds.length > 0 ? `（${builds[0]?.channel === 'STABLE' || builds[0]?.channel ? (builds.find((b) => b.channel === 'STABLE') ?? builds[0])?.build : builds[0]?.build}）` : ''}
              </option>
              {(builds ?? []).slice(0, 40).map((b) => (
                <option key={b.build} value={b.build}>
                  #{b.build}
                  {b.channel ? `（${b.channel}）` : ''}
                </option>
              ))}
            </select>
            {buildsLoading ? <span className="field-hint">正在获取构建列表…</span> : null}
            {builds && builds.length === 0 && !buildsLoading ? <span className="field-hint field-hint-error">该版本没有可用的构建。</span> : null}
          </label>
        ) : null}
        {progress ? <ProgressBar progress={progress} /> : null}
        <div className="banner banner-info">创建后只生成 <code>eula=false</code> 的 eula.txt 模板与 server.properties 模板；同意 EULA 需要你在下一步显式确认。</div>
      </div>
    </Modal>
  );
}

function EulaDialog({ server, onClose, onAccepted }: { server: ServerDetails; onClose: () => void; onAccepted: (server: ServerDetails) => Promise<void> }) {
  const toast = useToast();
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);

  const accept = async () => {
    if (!checked) return;
    setBusy(true);
    try {
      const updated = await call<ServerDetails>('servers.acceptEula', { id: server.id, confirmed: true });
      await onAccepted(updated);
    } catch (error) {
      toast.error(error, '写入 EULA 失败');
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`同意 Minecraft EULA：${server.name}`}
      width={560}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={() => void accept()} disabled={!checked || busy} data-testid="confirm-eula-btn">
            {busy ? '写入中…' : '确认同意并写入 eula=true'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <p>
          Minecraft 服务端的运行需要你同意 <a className="link" onClick={() => void call('shell.openExternal', { url: EULA_URL })}>{EULA_URL}</a>（Minecraft EULA）。本启动器不会代替你同意该协议，也绝不会在创建或下载时静默写入 <code>eula=true</code>。
        </p>
        <p className="muted small">
          目录：<span className="mono">{server.dir}</span>
          <br />
          确认后，eula.txt 中的 <code>eula=false</code> 会被替换为 <code>eula=true</code>，并记录确认时间。
        </p>
        <label className="radio-line checkbox-big">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} data-testid="eula-checkbox" />
          <span>
            我已阅读并同意 Minecraft EULA（<span className="mono">{EULA_URL}</span>），并确认该服务端实例将写入 eula=true。
          </span>
        </label>
      </div>
    </Modal>
  );
}

