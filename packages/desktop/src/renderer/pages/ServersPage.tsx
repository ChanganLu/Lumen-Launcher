import { useCallback, useEffect, useRef, useState } from 'react';
import type { ImportInspection, ImportProfileToServerResult, JobProgress, Requirement, ServerBuildSummary, ServerDetails, ServerProcessInfo, ServerType } from '../../shared/api';
import { call, formatBytes, formatTime, loaderTypeLabel, modSideLabel, modSideTone, newJobId, shortHash } from '../lib';
import { Badge, ConfirmDialog, Modal, ProgressBar, Spinner, useToast } from '../ui';
import { LocalImportDialog } from '../LocalImportDialog';
import { LibraryPickerDialog } from '../LibraryPickerDialog';
import { ImportProfileServerDialog } from './ImportProfileServerDialog';
import { ServerConfigDialog } from './ServerConfigDialog';
import type { ServerRuntime } from '../App';

const SERVER_TYPE_INFO: { id: ServerType; label: string; buildLabel: string; supportsMods: boolean }[] = [
  { id: 'paper', label: 'Paper', buildLabel: '构建号', supportsMods: false },
  { id: 'purpur', label: 'Purpur', buildLabel: '构建号', supportsMods: false },
  { id: 'fabric', label: 'Fabric', buildLabel: 'Fabric 加载器版本', supportsMods: true },
  { id: 'forge', label: 'Forge', buildLabel: 'Forge 版本', supportsMods: true },
  { id: 'neoforge', label: 'NeoForge', buildLabel: 'NeoForge 版本', supportsMods: true },
  { id: 'vanilla', label: 'Vanilla 原版', buildLabel: '', supportsMods: false },
];
const SERVER_TYPE_LABELS: Record<string, string> = Object.fromEntries(SERVER_TYPE_INFO.map((t) => [t.id, t.label]));
const SERVER_TYPE_DESCRIPTIONS: Record<string, string> = {
  paper: '高性能插件服务端（PaperMC Fill v3 API，校验 SHA256）',
  purpur: '基于 Paper 的可配置服务端（Purpur API，校验 MD5）',
  fabric: 'Fabric 服务端（官方安装器，支持模组）',
  forge: 'Forge 服务端（官方安装器，支持模组）',
  neoforge: 'NeoForge 服务端（官方安装器 / 镜像改写，支持模组）',
  vanilla: 'Mojang 官方服务端（校验 SHA1）',
};
const EULA_URL = 'https://aka.ms/MinecraftEULA';

function typeInfo(type: ServerType) {
  return SERVER_TYPE_INFO.find((t) => t.id === type) ?? SERVER_TYPE_INFO[0]!;
}

function commandFor(server: ServerDetails): string {
  const min = server.java?.minMemoryMb ?? 512;
  const max = server.java?.maxMemoryMb ?? ((server.javaMajor ?? 21) >= 25 ? 4096 : 2048);
  const mem = `-Xms${min}M -Xmx${max}M`;
  if (server.launch.kind === 'args') {
    const isWin = /win/i.test(server.launch.winArgsFile ?? '') || !server.launch.unixArgsFile;
    const argsFile = isWin ? server.launch.winArgsFile : server.launch.unixArgsFile;
    return `java ${mem} @user_jvm_args.txt @${argsFile} nogui`;
  }
  return `java ${mem} -jar ${server.launch.jarFile} nogui`;
}

export function ServersPage({ progressMap, serverRuntime }: { progressMap: Record<string, JobProgress>; serverRuntime: Record<string, ServerRuntime> }) {
  const toast = useToast();
  const [servers, setServers] = useState<ServerDetails[] | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [eulaTarget, setEulaTarget] = useState<ServerDetails | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ServerDetails | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [expandedCmd, setExpandedCmd] = useState<string | null>(null);
  const [showImportProfile, setShowImportProfile] = useState(false);
  const [configTarget, setConfigTarget] = useState<ServerDetails | null>(null);
  const [startBusy, setStartBusy] = useState<string | null>(null);
  const [stopTarget, setStopTarget] = useState<ServerDetails | null>(null);
  const [stopping, setStopping] = useState(false);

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

  const copyCommand = async (server: ServerDetails) => {
    const command = `cd "${server.dir}" && ${commandFor(server)}`;
    try {
      await navigator.clipboard.writeText(command);
      toast.success('已复制启动命令到剪贴板');
    } catch {
      setExpandedCmd(server.id);
    }
  };

  const startServer = async (server: ServerDetails) => {
    setStartBusy(server.id);
    try {
      const info = await call<ServerProcessInfo>('servers.start', { id: server.id });
      toast.success(`已启动服务端「${server.name}」（后台运行，PID ${info.pid ?? '?'}，端口 ${server.port}）`);
    } catch (error) {
      toast.error(error, '启动服务端失败');
    } finally {
      setStartBusy(null);
    }
  };

  const confirmStop = async () => {
    if (!stopTarget) return;
    setStopping(true);
    try {
      const info = await call<ServerProcessInfo>('servers.stop', { id: stopTarget.id });
      if (info.state === 'stopped') toast.success(`服务端「${stopTarget.name}」已停止`);
      else toast.info(`已发送停止命令；当前状态：${info.state}`);
      setStopTarget(null);
    } catch (error) {
      toast.error(error, '停止服务端失败');
    } finally {
      setStopping(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await call<{ id: string }>('servers.delete', { id: deleteTarget.id, confirmed: true });
      toast.success(`已删除服务端「${deleteTarget.name}」（资源库中的共享对象未被删除）`);
      setDeleteTarget(null);
      await reload();
    } catch (error) {
      toast.error(error, '删除服务端失败');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>服务端</h1>
          <p className="page-sub">服务端实例保存在独立目录（servers/），与客户端实例（instances/）严格分离。下载后校验哈希，并生成 server.properties 与 eula.txt 模板。</p>
        </div>
        <div className="inline-row">
          <button className="btn" onClick={() => setShowImportProfile(true)} data-testid="import-profile-server-btn" title="从已有游戏配置创建服务端：保留版本与加载器，过滤仅客户端模组/资源包，可强制保留部分模组">
            从配置导入服务端…
          </button>
          <button className="btn btn-primary" onClick={() => setShowCreate(true)} data-testid="new-server-btn">
            + 新建服务端
          </button>
        </div>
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
            <div className="empty-hint">支持 Paper、Purpur、Fabric、Forge、NeoForge 与 Vanilla。点击“新建服务端”，或“从配置导入服务端”保留已有游戏配置的版本/加载器并过滤客户端内容；Fabric/Forge/NeoForge 服务端支持添加模组、从资源库导入模组，并可在启动器内直接（后台）启动/停止。</div>
          </div>
        </div>
      ) : (
        <div className="server-grid">
          {servers.map((server) => {
            const info = typeInfo(server.type);
            const runtime = serverRuntime[server.id];
            const activeState = runtime?.state;
            const active = activeState === 'starting' || activeState === 'running' || activeState === 'stopping';
            return (
              <div className="card server-card" key={server.id} data-testid={`server-card-${server.id}`}>
                <div className="server-head">
                  <div>
                    <div className="server-name">{server.name}</div>
                    <div className="server-id mono">{server.id}</div>
                  </div>
                  <div className="server-badges">
                    <Badge tone="blue">{SERVER_TYPE_LABELS[server.type] ?? server.type}</Badge>
                    <Badge>MC {server.minecraft}</Badge>
                    {server.loaderVersion ? <Badge>加载器 {server.loaderVersion}</Badge> : <Badge>构建 #{server.build}</Badge>}
                    <Badge>端口 {server.port}</Badge>
                    {info.supportsMods ? <Badge tone="purple">模组 {server.mods.length}</Badge> : null}
                    {activeState === 'starting' ? <Badge tone="blue">启动中</Badge> : null}
                    {activeState === 'running' ? <Badge tone="green">运行中</Badge> : null}
                    {activeState === 'stopping' ? <Badge tone="amber">停止中</Badge> : null}
                    {activeState === 'failed' ? <Badge tone="red">启动失败</Badge> : null}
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
                  {server.launch.kind === 'jar' ? (
                    <div>
                      <span className="kv-label">Jar</span> <span className="mono">{server.launch.jarFile}</span>
                      {server.jar ? (
                        <>
                          {' '}
                          · {formatBytes(server.jar.size)}
                          {server.hashes ? ` · ${server.hashes.algo} ${shortHash(server.hashes.primary, 16)}` : ''}
                        </>
                      ) : (
                        <> · 由安装器生成</>
                      )}
                    </div>
                  ) : (
                    <div>
                      <span className="kv-label">启动参数</span> <span className="mono">@{server.launch.winArgsFile}</span>
                      <span className="muted small">（Linux/macOS 用 @{server.launch.unixArgsFile}）</span>
                    </div>
                  )}
                  <div>
                    <span className="kv-label">目录</span> <span className="mono">{server.dir}</span>
                  </div>
                  <div>
                    <span className="kv-label">监听</span> 端口 <b>{server.port}</b>（可在“服务器配置”中修改；新建实例会自动避开已占用端口） · 主世界目录 <span className="mono">{server.levelName}</span>
                  </div>
                  <div>
                    <span className="kv-label">配置</span> 正版验证 {server.properties.onlineMode ? '开启' : '关闭'} · 最大人数 {server.properties.maxPlayers} · 显示距离 {server.properties.viewDistance} / 模拟距离 {server.properties.simulationDistance} · 内存 <span className="mono">-Xms{server.java.minMemoryMb}M -Xmx{server.java.maxMemoryMb}M</span>
                  </div>
                  <div>
                    <span className="kv-label">Java</span> 需要 Java {server.javaMajor ?? '（请参考对应版本要求）'}+ · 创建于 {formatTime(server.createdAt)}
                    {server.eulaAcceptedAt ? ` · 同意 EULA 于 ${formatTime(server.eulaAcceptedAt)}` : ''}
                  </div>
                </div>
                <div className="server-actions">
                  {active ? (
                    <button className="btn btn-small btn-danger" onClick={() => setStopTarget(server)} disabled={activeState === 'stopping'} data-testid={`stop-server-${server.id}`} title="向服务端控制台发送 stop 命令并等待退出；超时会强制结束">
                      {activeState === 'stopping' ? '正在停止…' : '停止服务器…'}
                    </button>
                  ) : (
                    <button
                      className="btn btn-small btn-primary"
                      onClick={() => void startServer(server)}
                      disabled={startBusy === server.id || server.eulaState !== 'accepted'}
                      data-testid={`start-server-${server.id}`}
                      title={server.eulaState !== 'accepted' ? '需先显式同意 Minecraft EULA 才能启动' : '由启动器在后台启动并托管进程，可在下方控制台查看日志并随时停止'}
                    >
                      {startBusy === server.id ? '正在启动…' : '启动服务器（后台）'}
                    </button>
                  )}
                  <button className="btn btn-small" onClick={() => setConfigTarget(server)} data-testid={`server-config-${server.id}`} title="修改 server.properties（正版验证/最大人数/显示距离/模拟距离等）与启动内存配置">
                    服务器配置…
                  </button>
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
                  <button className="btn btn-small btn-ghost-danger" onClick={() => setDeleteTarget(server)} disabled={active} data-testid={`delete-server-${server.id}`} title={active ? '服务端运行中，请先停止后再删除' : undefined}>
                    删除服务端…
                  </button>
                </div>
                {runtime?.state === 'failed' && runtime.info?.error ? (
                  <div className="banner banner-warn" data-testid={`server-error-${server.id}`}>启动失败：{runtime.info.error}</div>
                ) : null}
                {runtime && (active || (runtime.logs?.length ?? 0) > 0) ? <ServerConsole serverId={server.id} runtime={runtime} active={active} /> : null}
                {info.supportsMods ? <ServerModsPanel server={server} progressMap={progressMap} onReload={reload} /> : null}
              </div>
            );
          })}
        </div>
      )}

      {showCreate ? (
        <CreateServerDialog
          progressMap={progressMap}
          onClose={() => setShowCreate(false)}
          onCreated={async (server, typeLabel) => {
            setShowCreate(false);
            const ver = server.loaderVersion ? `加载器 ${server.loaderVersion}` : `#${server.build}`;
            toast.success(`已创建服务端「${server.name}」（${typeLabel} ${server.minecraft} ${ver}）。eula.txt 当前为 eula=false，等待你显式确认 EULA。`);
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

      {showImportProfile ? (
        <ImportProfileServerDialog
          progressMap={progressMap}
          onClose={() => setShowImportProfile(false)}
          onImported={async (result: ImportProfileToServerResult) => {
            setShowImportProfile(false);
            const skippedTotal = result.skippedClientMods.length + result.excludedMods.length;
            const summary = `已从配置导入服务端「${result.server.name}」（${result.server.type} ${result.server.minecraft} · 端口 ${result.server.port}）：保留 ${result.importedMods.length} 个模组${result.forcedKeptMods.length ? `（其中强制保留仅客户端 ${result.forcedKeptMods.length} 个，启动时若不匹配会报错）` : ''}，不保留 ${skippedTotal} 个（仅客户端默认过滤 ${result.skippedClientMods.length} 个 · 手动关闭 ${result.excludedMods.length} 个）、资源包 ${result.skippedResourcepacks} 个`;
            toast.success(summary);
            for (const failed of result.failedMods) {
              toast.push({ kind: 'error', message: `模组「${failed.title}」未能导入服务端：${failed.message}`, suggestion: failed.suggestion });
            }
            await reload();
          }}
        />
      ) : null}

      {configTarget ? (
        <ServerConfigDialog
          server={configTarget}
          running={['starting', 'running', 'stopping'].includes(serverRuntime[configTarget.id]?.state ?? '')}
          onClose={() => setConfigTarget(null)}
          onSaved={async (updated) => {
            setConfigTarget(null);
            toast.success(`已保存服务端「${updated.name}」配置：server.properties 与内存配置（-Xms${updated.java.minMemoryMb}M -Xmx${updated.java.maxMemoryMb}M）已更新`);
            await reload();
          }}
        />
      ) : null}

      {stopTarget ? (
        <ConfirmDialog
          title={`停止服务端：${stopTarget.name}`}
          cancelLabel="取消"
          confirmLabel="停止服务器"
          danger
          busy={stopping}
          onCancel={() => setStopTarget(null)}
          onConfirm={() => void confirmStop()}
          message={
            <div className="form-grid">
              <div>将向服务端控制台发送 <code>stop</code> 命令并等待保存世界后退出（超时会强制结束进程）。</div>
              <div className="muted small">停止后可再次启动；服务端数据保存在 <span className="mono">{stopTarget.dir}</span>。</div>
            </div>
          }
        />
      ) : null}

      {deleteTarget ? (
        <ConfirmDialog
          title={`删除服务端：${deleteTarget.name}`}
          cancelLabel="取消"
          confirmLabel="确认删除服务端"
          danger
          busy={deleting}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void confirmDelete()}
          message={
            <div className="form-grid">
              <div className="banner banner-warn">
                将<strong>递归删除</strong>服务端实例目录（包括世界存档、server.properties、eula.txt、已安装的库与模组文件）：
                <div className="mono small">{deleteTarget.dir}</div>
              </div>
              <div className="muted small">内容寻址资源库（library/objects）中的共享对象不会被删除；其它服务端与客户端实例不受影响。此操作不可撤销。</div>
            </div>
          }
        />
      ) : null}
    </div>
  );
}

function ServerModsPanel({
  server,
  progressMap,
  onReload,
}: {
  server: ServerDetails;
  progressMap: Record<string, JobProgress>;
  onReload: () => Promise<void>;
}) {
  const toast = useToast();
  const [slug, setSlug] = useState('');
  const [source, setSource] = useState<'modrinth' | 'curseforge'>('modrinth');
  const [channel, setChannel] = useState<'release' | 'beta' | 'alpha'>('release');
  const [busy, setBusy] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [importPreview, setImportPreview] = useState<{ filePath: string; filename: string; inspection: ImportInspection } | null>(null);
  const [showLibraryPicker, setShowLibraryPicker] = useState(false);
  const [libraryPreview, setLibraryPreview] = useState<{ hash: string; filename: string; inspection: ImportInspection } | null>(null);
  const progress = jobId ? progressMap[jobId] : undefined;

  const addMod = async () => {
    const project = slug.trim();
    if (!project) return;
    const id = `srvmod-${newJobId()}`;
    setJobId(id);
    setBusy('add');
    try {
      const input: Partial<Requirement> = { source, project, mode: 'auto', channel };
      await call<ServerDetails>('servers.addMod', { id: server.id, input, jobId: id });
      toast.success(`已添加模组「${project}」并安装到服务端 mods/`);
      setSlug('');
      await onReload();
    } catch (error) {
      toast.error(error, '添加服务端模组失败');
    } finally {
      setBusy(null);
      setJobId(null);
    }
  };

  const removeMod = async (index: number) => {
    const target = server.mods[index];
    const id = `srvmod-${newJobId()}`;
    setJobId(id);
    setBusy(`remove-${index}`);
    try {
      await call<ServerDetails>('servers.removeMod', { id: server.id, index, jobId: id });
      toast.info(`已移除模组「${target?.title ?? target?.project ?? index}」并清理对应文件`);
      await onReload();
    } catch (error) {
      toast.error(error, '移除服务端模组失败');
    } finally {
      setBusy(null);
      setJobId(null);
    }
  };

  const pickLocalMod = async () => {
    setPicking(true);
    try {
      const filePath = await call<string | null>('dialog.pickFile', {
        title: '选择要导入服务端的模组文件',
        filters: [
          { name: '模组文件', extensions: ['jar', 'zip'] },
          { name: '所有文件', extensions: ['*'] },
        ],
      });
      if (!filePath) return;
      const inspection = await call<ImportInspection>('servers.inspectMod', { id: server.id, filePath });
      setImportPreview({ filePath, filename: inspection.filename, inspection });
    } catch (error) {
      toast.error(error, '检查本地模组失败');
    } finally {
      setPicking(false);
    }
  };

  const confirmLocalImport = async (force: boolean) => {
    if (!importPreview) return;
    const id = `srvmod-${newJobId()}`;
    setJobId(id);
    setBusy('import');
    try {
      await call('servers.importMod', { id: server.id, filePath: importPreview.filePath, force, jobId: id });
      toast.success(force ? `已强制导入不兼容模组「${importPreview.filename}」` : `已导入本地模组「${importPreview.filename}」`);
      setImportPreview(null);
      await onReload();
    } catch (error) {
      toast.error(error, '导入服务端模组失败');
    } finally {
      setBusy(null);
      setJobId(null);
    }
  };

  const chooseLibraryMod = async (hash: string) => {
    try {
      const inspection = await call<ImportInspection>('servers.inspectLibraryMod', { id: server.id, hash });
      setShowLibraryPicker(false);
      setLibraryPreview({ hash, filename: inspection.filename, inspection });
    } catch (error) {
      toast.error(error, '检查资源库模组失败');
    }
  };

  const confirmLibraryImport = async (force: boolean) => {
    if (!libraryPreview) return;
    const id = `srvmod-${newJobId()}`;
    setJobId(id);
    setBusy('library-import');
    try {
      await call('servers.importLibraryMod', { id: server.id, hash: libraryPreview.hash, force, jobId: id });
      toast.success(force ? `已从资源库强制导入不兼容模组「${libraryPreview.filename}」` : `已从资源库导入模组「${libraryPreview.filename}」`);
      setLibraryPreview(null);
      await onReload();
    } catch (error) {
      toast.error(error, '从资源库导入服务端模组失败');
    } finally {
      setBusy(null);
      setJobId(null);
    }
  };

  const mainLocked = (req: Requirement) =>
    server.lockedMods.find(
      (m) => !m.dependencyOf && (m.project === req.project || (req.projectId && m.projectId === req.projectId) || (req.title && m.title === req.title)),
    );
  const attachedDeps = new Set<string>();
  for (const req of server.mods) {
    const lock = mainLocked(req);
    if (!lock) continue;
    for (const dep of server.lockedMods) {
      if (dep.dependencyOf && dep.dependencyOf.toLowerCase() === lock.project.toLowerCase()) attachedDeps.add(dep.projectId ?? dep.project);
    }
  }
  const looseDeps = server.lockedMods.filter((m) => m.dependencyOf && !attachedDeps.has(m.projectId ?? m.project));

  return (
    <div className="server-mods" data-testid={`server-mods-${server.id}`}>
      <div className="server-mods-head">
        <strong>服务端模组</strong>
        <span className="muted small">
          仅支持 Fabric / Forge / NeoForge 服务端；模组文件会下载、校验并复制到 <span className="mono">mods/</span>
        </span>
      </div>
      {server.mods.length === 0 ? (
        <div className="muted small">还没有添加模组。</div>
      ) : (
        <div className="req-list">
          {server.mods.map((req, index) => {
            const lock = mainLocked(req);
            const side = req.local?.side ?? lock?.side;
            const deps = lock ? server.lockedMods.filter((m) => m.dependencyOf && m.dependencyOf.toLowerCase() === lock.project.toLowerCase()) : [];
            return (
              <div className="req-item" key={`${req.source}:${req.project}:${index}`} data-testid={`server-mod-${server.id}-${index}`}>
                <div className="req-row">
                  <div className="req-main">
                    <div className="req-title-line">
                      <span className="req-title">{req.title ?? lock?.title ?? req.project}</span>
                      <span className="req-slug">{req.project}</span>
                      {req.source === 'curseforge' ? <Badge tone="amber">CurseForge</Badge> : null}
                      {req.source === 'local' ? <Badge tone="purple">本地导入</Badge> : null}
                      {req.source === 'local' && req.local?.allowIncompatible ? <Badge tone="red">强制导入（不兼容）</Badge> : null}
                      {lock?.forceReasons && lock.forceReasons.length > 0 ? <Badge tone="red">强制覆盖（不匹配）</Badge> : null}
                      {side ? <Badge tone={modSideTone(side)}>{modSideLabel(side)}</Badge> : null}
                    </div>
                    <div className="req-status">
                      {lock ? (
                        <>
                          <span className="req-arrow">→</span>
                          <span className="resolved-version">{lock.versionNumber}</span>
                          <Badge tone={lock.versionType === 'release' ? 'green' : lock.versionType === 'unknown' ? 'default' : 'amber'}>{lock.versionType}</Badge>
                          <span className="req-file mono" title={lock.filename}>
                            {lock.filename}
                          </span>
                        </>
                      ) : (
                        <span className="muted">未解析到匹配版本</span>
                      )}
                    </div>
                    {req.source === 'local' && req.local?.allowIncompatible ? (
                      <div className="req-local-reasons">
                        导入时版本检查未通过，已由用户强制导入{req.local.reasons && req.local.reasons.length > 0 ? `：${req.local.reasons.join('；')}` : ''}。服务端启动时若确实不匹配将由游戏/加载器报错。
                      </div>
                    ) : null}
                    {lock?.forceReasons && lock.forceReasons.length > 0 ? (
                      <div className="req-local-reasons">
                        手动强制覆盖的不匹配版本：{lock.forceReasons.join('；')}。服务端启动时若确实不兼容将由游戏/加载器报错。
                      </div>
                    ) : null}
                  </div>
                  <div className="req-actions">
                    <button className="btn btn-small btn-ghost-danger" onClick={() => void removeMod(index)} disabled={busy !== null} data-testid={`remove-server-mod-${server.id}-${index}`}>
                      {busy === `remove-${index}` ? '移除中…' : '移除'}
                    </button>
                  </div>
                </div>
                {deps.map((dep) => (
                  <div className="dep-row" key={`${dep.projectId ?? dep.project}:${dep.versionId}`}>
                    <span className="dep-mark">└ 必需依赖</span>
                    <span className="dep-title">{dep.title}</span>
                    <span className="req-arrow">→</span>
                    <span className="resolved-version">{dep.versionNumber}</span>
                  </div>
                ))}
              </div>
            );
          })}
          {looseDeps.length > 0 ? (
            <div className="loose-deps">
              <div className="loose-deps-title">其它自动依赖</div>
              {looseDeps.map((dep) => (
                <div className="dep-row" key={`${dep.projectId ?? dep.project}:${dep.versionId}`}>
                  <span className="dep-mark">└ {dep.dependencyOf} 的依赖</span>
                  <span className="dep-title">{dep.title}</span>
                  <span className="req-arrow">→</span>
                  <span className="resolved-version">{dep.versionNumber}</span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      )}
      <div className="inline-row">
        <select className="select" value={source} onChange={(e) => setSource(e.target.value as 'modrinth' | 'curseforge')} disabled={busy !== null} aria-label="模组来源">
          <option value="modrinth">Modrinth</option>
          <option value="curseforge">CurseForge</option>
        </select>
        <input
          className="input grow"
          value={slug}
          onChange={(e) => setSlug(e.target.value)}
          placeholder={source === 'modrinth' ? '输入 Modrinth 项目名（slug），例如 fabric-api / lithium' : '输入 CurseForge slug 或 modId（需在设置中配置 API Key）'}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void addMod();
          }}
          disabled={busy !== null}
          data-testid={`server-mod-input-${server.id}`}
        />
        <select className="select" value={channel} onChange={(e) => setChannel(e.target.value as 'release' | 'beta' | 'alpha')} disabled={busy !== null} title="自动选择的版本通道">
          <option value="release">仅 release</option>
          <option value="beta">含 beta</option>
          <option value="alpha">含 alpha</option>
        </select>
        <button className="btn btn-primary btn-small" onClick={() => void addMod()} disabled={busy !== null || !slug.trim()} data-testid={`server-mod-add-${server.id}`}>
          {busy === 'add' ? '解析并安装中…' : '添加模组'}
        </button>
        <button className="btn btn-small btn-primary" onClick={() => setShowLibraryPicker(true)} disabled={busy !== null} data-testid={`server-mod-import-library-${server.id}`}>
          从资源库导入模组…
        </button>
        <button className="btn btn-small" onClick={() => void pickLocalMod()} disabled={busy !== null || picking} data-testid={`server-mod-import-${server.id}`}>
          {picking ? '检查中…' : '导入本地模组…'}
        </button>
      </div>
      {progress ? <ProgressBar progress={progress} /> : null}
      {showLibraryPicker ? (
        <LibraryPickerDialog
          kind="mod"
          title={`从资源库导入模组到服务端「${server.name}」`}
          onPick={chooseLibraryMod}
          onClose={() => setShowLibraryPicker(false)}
        />
      ) : null}
      {importPreview ? (
        <LocalImportDialog
          targetLabel={`服务端「${server.name}」（${loaderTypeLabel(server.type)} ${server.loaderVersion ?? server.minecraft} · MC ${server.minecraft}）`}
          inspection={importPreview.inspection}
          onCancel={() => setImportPreview(null)}
          onConfirm={confirmLocalImport}
        />
      ) : null}
      {libraryPreview ? (
        <LocalImportDialog
          targetLabel={`服务端「${server.name}」（${loaderTypeLabel(server.type)} ${server.loaderVersion ?? server.minecraft} · MC ${server.minecraft}）`}
          inspection={libraryPreview.inspection}
          onCancel={() => setLibraryPreview(null)}
          onConfirm={confirmLibraryImport}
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
  const info = typeInfo(type);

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
          toast.error(error, '获取构建/加载器版本列表失败');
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

  const isLoaderType = type === 'fabric' || type === 'forge' || type === 'neoforge';
  const preferredBuild = builds?.find((b) => b.channel === 'RECOMMENDED' || b.channel === 'STABLE') ?? builds?.[0];

  return (
    <Modal
      title="新建服务端"
      width={640}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={creating}>
            取消
          </button>
          <button className="btn btn-primary" onClick={() => void submit()} disabled={creating || !name.trim() || !mcVersion} data-testid="create-server-submit">
            {creating ? (isLoaderType ? '正在运行安装器（可能需要几分钟）…' : '正在下载并校验…') : '创建服务端'}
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
              {SERVER_TYPE_INFO.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
            <span className="field-hint">{SERVER_TYPE_DESCRIPTIONS[type]}</span>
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
            <span className="field-label">{info.buildLabel}</span>
            <select className="select" value={build} onChange={(e) => setBuild(e.target.value)} disabled={buildsLoading || !builds || builds.length === 0} data-testid="server-build-select">
              <option value="">
                {isLoaderType ? '自动' : '最新'}
                {preferredBuild ? `（${preferredBuild.build}${preferredBuild.channel ? ` · ${preferredBuild.channel}` : ''}）` : ''}
              </option>
              {(builds ?? []).slice(0, 60).map((b) => (
                <option key={b.build} value={b.build}>
                  {isLoaderType ? b.build : `#${b.build}`}
                  {b.channel ? `（${b.channel}）` : ''}
                </option>
              ))}
            </select>
            {buildsLoading ? <span className="field-hint">正在获取{info.buildLabel}列表…</span> : null}
            {builds && builds.length === 0 && !buildsLoading ? <span className="field-hint field-hint-error">该版本没有可用的{info.buildLabel}。</span> : null}
            {isLoaderType ? <span className="field-hint">首次创建会运行官方安装器下载依赖库（NeoForge 在官方源不可达时自动改写为 BMCLAPI 镜像）。</span> : null}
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

function ServerConsole({ serverId, runtime, active }: { serverId: string; runtime: ServerRuntime; active: boolean }) {
  const boxRef = useRef<HTMLPreElement | null>(null);
  const logs = runtime.logs ?? [];
  useEffect(() => {
    const el = boxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs.length]);
  const stateLabel = runtime.state === 'running' ? '运行中' : runtime.state === 'starting' ? '启动中' : runtime.state === 'stopping' ? '停止中' : runtime.state === 'failed' ? '启动失败' : '已停止';
  return (
    <details className="server-console" open={active} data-testid={`server-console-${serverId}`}>
      <summary>
        服务端控制台 · {stateLabel}
        {runtime.info?.pid ? ` · PID ${runtime.info.pid}` : ''}
        {runtime.info?.port ? ` · 端口 ${runtime.info.port}` : ''}
        {runtime.info?.logFile ? ` · 日志文件 ${runtime.info.logFile}` : ''}
      </summary>
      <pre className="server-log-box" ref={boxRef}>
        {logs.length > 0 ? logs.join('\n') : '（等待服务端输出…）'}
      </pre>
    </details>
  );
}
