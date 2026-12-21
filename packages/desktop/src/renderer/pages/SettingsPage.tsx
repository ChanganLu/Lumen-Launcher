import { useCallback, useEffect, useState } from 'react';
import type { AppInfo, JavaProbe, ProvisionedRuntime } from '../../shared/api';
import type { ConfigPatch, LauncherConfig, MirrorId } from '@lumen/core';
import { call, formatTime } from '../lib';
import { Badge, ConfirmDialog, Modal, Spinner, useToast } from '../ui';

interface SettingsPageProps {
  appInfo: AppInfo;
  config: LauncherConfig;
  updateConfig: (patch: ConfigPatch) => Promise<LauncherConfig>;
}

export function SettingsPage({ appInfo, config, updateConfig }: SettingsPageProps) {
  const toast = useToast();
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const applyPatch = async (key: string, patch: ConfigPatch, successMessage: string) => {
    setBusyKey(key);
    try {
      await updateConfig(patch);
      toast.success(successMessage);
    } catch (error) {
      toast.error(error, '保存设置失败');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>设置</h1>
          <p className="page-sub">配置保存在数据目录的 config.json 中；默认值（如下载源）会显示在对应选项旁。</p>
        </div>
      </header>

      <MirrorCard config={config} busy={busyKey === 'mirror'} onChange={(mirror) => void applyPatch('mirror', { mirror }, `已切换下载源为：${mirror === 'bmclapi' ? 'BMCLAPI 镜像' : 'Mojang 官方源'}`)} />

      <CurseForgeCard config={config} onSave={(key) => applyPatch('curseforge', { curseForgeApiKey: key }, key ? '已保存 CurseForge API Key' : '已清空 CurseForge API Key')} busy={busyKey === 'curseforge'} />

      <ExperimentalStorageCard config={config} updateConfig={updateConfig} toast={toast} />

      <JavaCard config={config} updateConfig={updateConfig} toast={toast} />

      <AccountCard config={config} onSave={(username) => applyPatch('account', { account: { username } }, `已保存离线用户名：${username}`)} busy={busyKey === 'account'} />

      <div className="card">
        <div className="card-head">
          <div>
            <div className="card-title">下载与数据</div>
            <div className="card-sub">下载并发数在下次保存后对新的下载任务生效；下载失败会按次数重试并自动回退到另一个下载源。</div>
          </div>
        </div>
        <DownloadConcurrencyRow config={config} onSave={(n) => applyPatch('concurrency', { download: { concurrency: n } }, `已保存下载并发数：${n}`)} />
        <div className="kv-grid" style={{ marginTop: 12 }}>
          <div className="kv">
            <span className="kv-label">数据目录</span>
            <span className="kv-value mono">{appInfo.dataDir}</span>
          </div>
          <div className="kv">
            <span className="kv-label">平台</span>
            <span className="kv-value">
              {appInfo.platform} · {appInfo.runtimePlatformKey}
            </span>
          </div>
          <div className="kv">
            <span className="kv-label">版本</span>
            <span className="kv-value">Lumen Launcher v{appInfo.version}</span>
          </div>
        </div>
        <div className="inline-row" style={{ marginTop: 10 }}>
          <button className="btn btn-small" onClick={() => void call('shell.openPath', { path: appInfo.dataDir }).catch((e) => toast.error(e))}>
            打开数据目录
          </button>
          <span className="muted small">目录结构：profiles/（锁文件）、library/（内容寻址资源库）、instances/（客户端实例）、servers/（服务端实例）、meta/（元数据与 Java 运行时）</span>
        </div>
      </div>
    </div>
  );
}

function MirrorCard({ config, busy, onChange }: { config: LauncherConfig; busy: boolean; onChange: (mirror: MirrorId) => void }) {
  return (
    <div className="card" data-testid="mirror-card">
      <div className="card-head">
        <div>
          <div className="card-title">下载源（镜像）</div>
          <div className="card-sub">默认值：Mojang 官方源（official）。下载失败时自动重试并回退到另一个源。当前：{config.mirror === 'bmclapi' ? 'BMCLAPI 镜像' : 'Mojang 官方源'}。</div>
        </div>
      </div>
      <div className="storage-options">
        <label className={`storage-option ${config.mirror === 'official' ? 'selected' : ''}`}>
          <input type="radio" name="mirror" checked={config.mirror === 'official'} disabled={busy} onChange={() => onChange('official')} data-testid="mirror-official" />
          <div>
            <div className="storage-title">
              Mojang 官方源 <Badge tone="blue">默认</Badge>
            </div>
            <div className="storage-desc">直连 piston-meta / piston-data / libraries.minecraft.net / Fabric 官方服务器，失败时回退 BMCLAPI。</div>
          </div>
        </label>
        <label className={`storage-option ${config.mirror === 'bmclapi' ? 'selected' : ''}`}>
          <input type="radio" name="mirror" checked={config.mirror === 'bmclapi'} disabled={busy} onChange={() => onChange('bmclapi')} data-testid="mirror-bmclapi" />
          <div>
            <div className="storage-title">BMCLAPI 镜像</div>
            <div className="storage-desc">使用 bmclapi2.bangbang93.com 镜像（版本清单、资源、依赖库、Maven、Fabric Meta 等），失败时回退官方源。</div>
          </div>
        </label>
      </div>
    </div>
  );
}

function CurseForgeCard({ config, onSave, busy }: { config: LauncherConfig; onSave: (key: string) => void; busy: boolean }) {
  const [value, setValue] = useState(config.curseForgeApiKey);
  useEffect(() => {
    setValue(config.curseForgeApiKey);
  }, [config.curseForgeApiKey]);
  return (
    <div className="card" data-testid="curseforge-card">
      <div className="card-head">
        <div>
          <div className="card-title">CurseForge API Key</div>
          <div className="card-sub">CurseForge 下载必须配置 x-api-key（由你在 CurseForge for Studios 控制台申请）。留空则无法从 CurseForge 搜索或解析模组，Modrinth 来源不受影响。</div>
        </div>
        <Badge tone={config.curseForgeApiKey ? 'green' : 'amber'}>{config.curseForgeApiKey ? '已配置' : '未配置'}</Badge>
      </div>
      <div className="inline-row">
        <input
          className="input grow"
          type="password"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="$2a$10$...（CurseForge API Key）"
          data-testid="curseforge-key-input"
        />
        <button className="btn btn-primary" onClick={() => onSave(value.trim())} disabled={busy} data-testid="curseforge-key-save">
          {busy ? '保存中…' : '保存'}
        </button>
      </div>
    </div>
  );
}

function ExperimentalStorageCard({
  config,
  updateConfig,
  toast,
}: {
  config: LauncherConfig;
  updateConfig: (patch: ConfigPatch) => Promise<LauncherConfig>;
  toast: ReturnType<typeof useToast>;
}) {
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [ackChecked, setAckChecked] = useState(false);
  const [confirmDisable, setConfirmDisable] = useState(false);
  const [busy, setBusy] = useState(false);
  const enabled = config.experimentalSharedStorage;

  const openEnableFlow = () => {
    setAckChecked(false);
    setStep(1);
  };

  const enable = async () => {
    setBusy(true);
    try {
      await updateConfig({ experimentalSharedStorage: true });
      toast.push({ kind: 'warning', message: '实验性共享存储已开启', suggestion: '手动修改共享文件可能影响其他实例；复制/移动前请先关闭共享或使用导出。' });
      setStep(0);
    } catch (error) {
      toast.error(error, '开启失败');
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setBusy(true);
    try {
      await updateConfig({ experimentalSharedStorage: false });
      toast.success('实验性共享存储已关闭，所有配置恢复为复制策略');
      setConfirmDisable(false);
    } catch (error) {
      toast.error(error, '关闭失败');
    } finally {
      setBusy(false);
    }
  };

  const setMethod = async (method: 'hardlink' | 'symlink') => {
    try {
      await updateConfig({ sharedStorageMethod: method });
      toast.success(`共享方式已设为：${method === 'symlink' ? '符号链接' : '硬链接'}`);
    } catch (error) {
      toast.error(error, '保存失败');
    }
  };

  return (
    <div className="card" data-testid="experimental-card">
      <div className="card-head">
        <div>
          <div className="card-title">
            实验性共享存储 <Badge tone="amber">实验性 · 默认关闭</Badge>
          </div>
          <div className="card-sub">
            关闭时，所有配置始终使用“复制”策略。开启后，可选择“共享只读对象（硬链接/符号链接）”物化策略，让多个实例共享资源库中的只读对象以节省磁盘。
          </div>
        </div>
        <button
          className={`switch ${enabled ? 'on' : ''}`}
          role="switch"
          aria-checked={enabled}
          onClick={() => (enabled ? setConfirmDisable(true) : openEnableFlow())}
          data-testid="experimental-toggle"
        >
          <span className="switch-knob" />
          <span className="switch-text">{enabled ? '已开启' : '已关闭'}</span>
        </button>
      </div>

      {enabled ? (
        <>
          <div className="banner banner-warn" data-testid="experimental-warning">
            <strong>警告：</strong>共享只读对象通过硬链接/符号链接指向资源库。手动修改实例中的共享文件<strong>可能影响其他实例</strong>；复制/移动文件前请先关闭共享或使用导出。撤销本开关后，下次启动前会自动把共享链接恢复为真实副本。
          </div>
          <div className="field">
            <span className="field-label">共享方式</span>
            <div className="storage-options">
              <label className={`storage-option ${config.sharedStorageMethod === 'hardlink' ? 'selected' : ''}`}>
                <input type="radio" name="shared-method" checked={config.sharedStorageMethod === 'hardlink'} onChange={() => void setMethod('hardlink')} data-testid="shared-method-hardlink" />
                <div>
                  <div className="storage-title">硬链接（推荐）</div>
                  <div className="storage-desc">不占用额外空间，不需要管理员权限；要求资源库与实例位于同一磁盘分区。跨分区时自动回退为符号链接。</div>
                </div>
              </label>
              <label className={`storage-option ${config.sharedStorageMethod === 'symlink' ? 'selected' : ''}`}>
                <input type="radio" name="shared-method" checked={config.sharedStorageMethod === 'symlink'} onChange={() => void setMethod('symlink')} data-testid="shared-method-symlink" />
                <div>
                  <div className="storage-title">符号链接</div>
                  <div className="storage-desc">可跨分区；Windows 上创建符号链接需要开启“开发者模式”或以管理员身份运行，否则自动回退为硬链接。</div>
                </div>
              </label>
            </div>
          </div>
        </>
      ) : null}

      {step === 1 ? (
        <Modal
          title="开启实验性共享存储：风险提示（第 1/2 步）"
          width={600}
          onClose={() => setStep(0)}
          footer={
            <>
              <button className="btn" onClick={() => setStep(0)}>
                取消
              </button>
              <button className="btn btn-danger" onClick={() => setStep(2)} data-testid="experimental-step1-next">
                我已知晓，继续
              </button>
            </>
          }
        >
          <div className="warning-list">
            <p>开启后，配置中选择“共享只读对象”的实例会通过硬链接或符号链接与资源库（以及其他实例）共享同一份文件。请确认你理解以下风险：</p>
            <ul>
              <li>
                <b>手动修改文件可能影响其他实例</b>：共享对象的修改会立即反映到所有引用它的实例。
              </li>
              <li>
                <b>复制/移动前请先关闭共享或使用导出</b>：直接复制或移动链接可能得到链接而非文件，或影响其它实例。
              </li>
              <li>硬链接要求资源库与实例目录位于同一磁盘分区；符号链接在 Windows 上通常需要开发者模式或管理员权限，失败时会自动回退。</li>
              <li>资源库仍不会根据引用计数自动删除任何文件；撤销本开关后，实例会在下次启动前自动校验并恢复为真实副本。</li>
              <li>此功能为实验性，文件系统行为可能因平台与安全软件而异。</li>
            </ul>
          </div>
        </Modal>
      ) : null}

      {step === 2 ? (
        <Modal
          title="再次确认：开启实验性共享存储（第 2/2 步）"
          width={560}
          onClose={() => setStep(0)}
          footer={
            <>
              <button className="btn" onClick={() => setStep(0)} disabled={busy}>
                取消
              </button>
              <button className="btn btn-danger" onClick={() => void enable()} disabled={!ackChecked || busy} data-testid="experimental-confirm-enable">
                {busy ? '正在开启…' : '确认开启共享存储'}
              </button>
            </>
          }
        >
          <div className="form-grid">
            <div className="banner banner-warn">开启后，你可以在配置的“Java 与启动选项”中选择“共享只读对象（实验性）”。再次提醒：手动修改共享文件可能影响其他实例，复制/移动前请先关闭共享或使用导出。</div>
            <label className="radio-line checkbox-big">
              <input type="checkbox" checked={ackChecked} onChange={(e) => setAckChecked(e.target.checked)} data-testid="experimental-ack" />
              <span>我已理解并承担上述风险，确认开启实验性共享存储。</span>
            </label>
          </div>
        </Modal>
      ) : null}

      {confirmDisable ? (
        <ConfirmDialog
          title="关闭实验性共享存储"
          message="关闭后，所有配置将回到“复制”策略；现有共享链接会在下次启动（或校验修复）前被替换为真实文件副本，资源库对象不受影响。"
          confirmLabel="确认关闭"
          onConfirm={() => void disable()}
          onCancel={() => setConfirmDisable(false)}
          busy={busy}
        />
      ) : null}
    </div>
  );
}

function JavaCard({
  config,
  updateConfig,
  toast,
}: {
  config: LauncherConfig;
  updateConfig: (patch: ConfigPatch) => Promise<LauncherConfig>;
  toast: ReturnType<typeof useToast>;
}) {
  const [javas, setJavas] = useState<JavaProbe[] | null>(null);
  const [runtimes, setRuntimes] = useState<ProvisionedRuntime[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [javaPath, setJavaPath] = useState(config.java.path ?? '');
  const [saving, setSaving] = useState(false);
  const [toggling, setToggling] = useState(false);

  useEffect(() => {
    setJavaPath(config.java.path ?? '');
  }, [config.java.path]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [found, runtimesList] = await Promise.all([call<JavaProbe[]>('java.discover'), call<ProvisionedRuntime[]>('java.runtimes')]);
      setJavas(found);
      setRuntimes(runtimesList);
    } catch (error) {
      toast.error(error, '检测 Java 失败');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const savePath = async () => {
    setSaving(true);
    try {
      await updateConfig({ java: { path: javaPath.trim() ? javaPath.trim() : null } });
      toast.success(javaPath.trim() ? '已保存全局 Java 路径覆盖' : '已清除全局 Java 路径覆盖');
      await refresh();
    } catch (error) {
      toast.error(error, '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const toggleAutoDownload = async () => {
    setToggling(true);
    try {
      await updateConfig({ java: { autoDownloadRuntime: !config.java.autoDownloadRuntime } });
      toast.success(config.java.autoDownloadRuntime ? '已关闭自动下载 Java 运行时' : '已开启自动下载 Mojang Java 运行时');
    } catch (error) {
      toast.error(error, '保存失败');
    } finally {
      setToggling(false);
    }
  };

  return (
    <div className="card" data-testid="java-card">
      <div className="card-head">
        <div>
          <div className="card-title">Java 运行时</div>
          <div className="card-sub">
            启动时按“配置指定路径 → 全局路径 → 已下载的 Mojang 运行时 → 系统 Java（精确匹配游戏所需主版本优先）→ 自动下载 Mojang 运行时”的顺序选择。
          </div>
        </div>
        <button className="btn btn-small" onClick={() => void refresh()} disabled={loading}>
          {loading ? '检测中…' : '刷新检测'}
        </button>
      </div>

      <div className="form-grid">
        <div className="inline-row">
          <input
            className="input grow"
            value={javaPath}
            onChange={(e) => setJavaPath(e.target.value)}
            placeholder="全局 Java 可执行文件路径（留空 = 自动选择），例如 C:\\Program Files\\Java\\jdk-25\\bin\\java.exe"
            data-testid="global-java-path"
          />
          <button className="btn btn-primary" onClick={() => void savePath()} disabled={saving} data-testid="save-global-java">
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
        <div className="inline-row">
          <button className={`switch ${config.java.autoDownloadRuntime ? 'on' : ''}`} role="switch" aria-checked={config.java.autoDownloadRuntime} onClick={() => void toggleAutoDownload()} disabled={toggling} data-testid="auto-java-toggle">
            <span className="switch-knob" />
            <span className="switch-text">{config.java.autoDownloadRuntime ? '自动下载：开' : '自动下载：关'}</span>
          </button>
          <span className="muted small">缺少兼容的 Java 时，自动从 Mojang Java 运行时清单下载对应组件（如 java-runtime-epsilon / Java 25），逐文件校验 SHA1 后启用。</span>
        </div>

        <div className="java-lists">
          <div>
            <div className="sub-title">检测到的 Java</div>
            {javas === null ? (
              <Spinner label="检测中…" />
            ) : javas.length === 0 ? (
              <div className="muted small">未检测到可用 Java。</div>
            ) : (
              <div className="java-list">
                {javas.map((j) => (
                  <div className="java-item" key={j.path}>
                    <Badge tone="blue">Java {j.major}</Badge>
                    <span className="mono grow" title={j.path}>
                      {j.path}
                    </span>
                    <span className="muted small">
                      {j.version}
                      {j.vendor ? ` · ${j.vendor}` : ''}
                    </span>
                    {config.java.path === j.path ? <Badge tone="green">全局指定</Badge> : null}
                  </div>
                ))}
              </div>
            )}
          </div>
          <div>
            <div className="sub-title">已下载的 Mojang 运行时</div>
            {runtimes === null ? (
              <Spinner label="加载中…" />
            ) : runtimes.length === 0 ? (
              <div className="muted small">尚未下载任何运行时（首次启动需要时会自动下载）。</div>
            ) : (
              <div className="java-list">
                {runtimes.map((rt) => (
                  <div className="java-item" key={rt.dir}>
                    <Badge tone="purple">Java {rt.majorVersion}</Badge>
                    <span className="mono">{rt.component} {rt.versionName}</span>
                    <span className="muted small grow">{rt.javaPath}</span>
                    <Badge>下载于 {formatTime(rt.createdAt)}</Badge>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function AccountCard({ config, onSave, busy }: { config: LauncherConfig; onSave: (username: string) => void; busy: boolean }) {
  const [username, setUsername] = useState(config.account.username);
  useEffect(() => {
    setUsername(config.account.username);
  }, [config.account.username]);
  const trimmed = username.trim();
  return (
    <div className="card" data-testid="account-card">
      <div className="card-head">
        <div>
          <div className="card-title">账号</div>
          <div className="card-sub">当前版本使用离线账号启动（离线 UUID 由用户名按 Java 规则生成，无需正版验证；Microsoft 正版登录将在后续版本提供）。</div>
        </div>
        <Badge tone="blue">离线模式</Badge>
      </div>
      <div className="inline-row">
        <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="玩家名（3-16 个字符，不含空格）" maxLength={16} data-testid="account-username" />
        <button className="btn btn-primary" onClick={() => onSave(trimmed || 'Player')} disabled={busy || !trimmed} data-testid="account-save">
          {busy ? '保存中…' : '保存'}
        </button>
        <span className="muted small">离线 UUID 在启动时由玩家名确定性地生成；修改后对新启动的游戏生效。</span>
      </div>
    </div>
  );
}

function DownloadConcurrencyRow({ config, onSave }: { config: LauncherConfig; onSave: (n: number) => void }) {
  const [value, setValue] = useState(String(config.download.concurrency));
  useEffect(() => {
    setValue(String(config.download.concurrency));
  }, [config.download.concurrency]);
  const parsed = Number(value);
  const valid = Number.isInteger(parsed) && parsed >= 1 && parsed <= 64;
  return (
    <div className="inline-row">
      <label className="field-label" style={{ marginRight: 8 }}>
        下载并发数（1–64，默认 {config.download.concurrency}）
      </label>
      <input className="input" type="number" min={1} max={64} value={value} onChange={(e) => setValue(e.target.value)} style={{ width: 100 }} data-testid="download-concurrency" />
      <button className="btn btn-primary btn-small" onClick={() => onSave(parsed)} disabled={!valid}>
        保存
      </button>
      {!valid ? <span className="field-hint field-hint-error">请输入 1 到 64 之间的整数</span> : null}
    </div>
  );
}
