import { useCallback, useEffect, useState } from 'react';
import type {
  AppInfo,
  DeviceLoginStartDTO,
  JavaProbe,
  JobProgress,
  ProvisionedRuntime,
  PublicAccount,
  SwitchDataDirResultDTO,
  SwitchLibraryDirResultDTO,
} from '../../shared/api';
import type { AccentColor, ConfigPatch, LauncherConfig, MirrorId, ThemeMode } from '@lumen/core';
import { call, errorText, formatTime, joinPath, newJobId } from '../lib';
import { Badge, ConfirmDialog, Modal, ProgressBar, Spinner, useToast, type ToastApi } from '../ui';

interface SettingsPageProps {
  appInfo: AppInfo;
  config: LauncherConfig;
  updateConfig: (patch: ConfigPatch) => Promise<LauncherConfig>;
  refreshConfig: () => Promise<LauncherConfig>;
  onConfigReplaced: (config: LauncherConfig) => void;
  progressMap: Record<string, JobProgress>;
}

export function SettingsPage({ appInfo, config, updateConfig, refreshConfig, onConfigReplaced, progressMap }: SettingsPageProps) {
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
          <p className="page-sub">设置保存在数据目录的 config.json 中；默认值（如下载源）会显示在对应选项旁。</p>
        </div>
      </header>

      <LanguageCard config={config} updateConfig={updateConfig} toast={toast} />

      <AppearanceCard config={config} updateConfig={updateConfig} toast={toast} />

      <MirrorCard config={config} busy={busyKey === 'mirror'} onChange={(mirror) => void applyPatch('mirror', { mirror }, `已切换下载源为：${mirror === 'bmclapi' ? 'BMCLAPI 镜像' : 'Mojang 官方源'}`)} />

      <AccountCard config={config} updateConfig={updateConfig} refreshConfig={refreshConfig} toast={toast} />

      <DirectoriesCard appInfo={appInfo} config={config} updateConfig={updateConfig} onConfigReplaced={onConfigReplaced} progressMap={progressMap} toast={toast} />

      <ExperimentalStorageCard config={config} updateConfig={updateConfig} toast={toast} />

      <JavaCard config={config} updateConfig={updateConfig} toast={toast} />

      <CurseForgeCard config={config} onSave={(key) => applyPatch('curseforge', { curseForgeApiKey: key }, key ? '已保存 CurseForge API Key' : '已清空 CurseForge API Key')} busy={busyKey === 'curseforge'} />
    </div>
  );
}

// ------------------------------ 界面语言 ------------------------------

function LanguageCard({ config, updateConfig, toast }: { config: LauncherConfig; updateConfig: (patch: ConfigPatch) => Promise<LauncherConfig>; toast: ToastApi }) {
  const language: 'en' | 'zh' = config.language === 'zh' ? 'zh' : 'en';
  const [busy, setBusy] = useState(false);

  const setLanguage = async (id: 'en' | 'zh') => {
    if (id === language) return;
    setBusy(true);
    try {
      await updateConfig({ language: id });
      toast.success(id === 'zh' ? '已切换界面语言：简体中文（下次启动仍保留）' : 'Language switched to English (remembered next launch)');
    } catch (error) {
      toast.error(error, '保存语言设置失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card" data-testid="language-card">
      <div className="card-head">
        <div>
          <div className="card-title">语言</div>
          <div className="card-sub">界面语言（默认 English）。切换立即生效并保存在 config.json，下次启动仍会保留。</div>
        </div>
      </div>
      <div className="form-grid">
        <div className="accent-swatches">
          <button className={`accent-swatch ${language === 'en' ? 'active' : ''}`} onClick={() => void setLanguage('en')} disabled={busy} data-testid="language-en">
            English{language === 'en' ? <span>✓</span> : null}
          </button>
          <button className={`accent-swatch ${language === 'zh' ? 'active' : ''}`} onClick={() => void setLanguage('zh')} disabled={busy} data-testid="language-zh">
            简体中文{language === 'zh' ? <span>✓</span> : null}
          </button>
        </div>
        <span className="field-hint">Language: English (default) or 简体中文. The choice applies immediately and is stored in config.json for the next launch.</span>
      </div>
    </div>
  );
}

// ------------------------------ 外观主题 ------------------------------

const THEME_OPTIONS: { id: ThemeMode; label: string }[] = [
  { id: 'dark', label: '深色' },
  { id: 'light', label: '浅色' },
  { id: 'system', label: '跟随系统' },
];

const ACCENT_OPTIONS: { id: AccentColor; label: string; color: string }[] = [
  { id: 'emerald', label: '翡翠绿', color: '#35d07f' },
  { id: 'blue', label: '星蓝', color: '#5b9dff' },
  { id: 'violet', label: '紫罗兰', color: '#a78bfa' },
  { id: 'amber', label: '琥珀', color: '#ffb454' },
  { id: 'rose', label: '玫红', color: '#ff7a95' },
];

function ThemePreview({ variant, accent }: { variant: ThemeMode; accent: string }) {
  const dark = { bg: '#161b24', side: '#0f141c', line: 'rgba(255,255,255,0.14)', border: '#293344' };
  const light = { bg: '#ffffff', side: '#eef1f7', line: 'rgba(15,23,42,0.14)', border: '#d5dce8' };
  const half = (palette: typeof dark, key: string) => (
    <div key={key} style={{ flex: 1, display: 'flex', background: palette.bg, borderRight: `1px solid ${palette.border}` }}>
      <div style={{ width: '28%', background: palette.side, borderRight: `1px solid ${palette.border}` }} />
      <div style={{ flex: 1, padding: 5, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ height: 6, width: '62%', borderRadius: 99, background: accent }} />
        <div style={{ height: 5, width: '85%', borderRadius: 99, background: palette.line }} />
        <div style={{ height: 5, width: '70%', borderRadius: 99, background: palette.line }} />
      </div>
    </div>
  );
  return (
    <div className="theme-preview" style={{ padding: 0 }}>
      {variant === 'dark' ? half(dark, 'd') : null}
      {variant === 'light' ? half(light, 'l') : null}
      {variant === 'system' ? (
        <>
          {half(dark, 'sd')}
          {half(light, 'sl')}
        </>
      ) : null}
    </div>
  );
}

function AppearanceCard({ config, updateConfig, toast }: { config: LauncherConfig; updateConfig: (patch: ConfigPatch) => Promise<LauncherConfig>; toast: ToastApi }) {
  const theme = config.appearance.theme;
  const accent = config.appearance.accent;
  const accentHex = ACCENT_OPTIONS.find((a) => a.id === accent)?.color ?? '#35d07f';
  const [busy, setBusy] = useState<string | null>(null);

  const setTheme = async (id: ThemeMode) => {
    if (id === theme) return;
    setBusy(`theme-${id}`);
    try {
      await updateConfig({ appearance: { theme: id } });
      toast.success(`已切换主题：${THEME_OPTIONS.find((t) => t.id === id)?.label ?? id}`);
    } catch (error) {
      toast.error(error, '保存主题失败');
    } finally {
      setBusy(null);
    }
  };

  const setAccent = async (id: AccentColor) => {
    if (id === accent) return;
    setBusy(`accent-${id}`);
    try {
      await updateConfig({ appearance: { accent: id } });
      toast.success(`已切换强调色：${ACCENT_OPTIONS.find((a) => a.id === id)?.label ?? id}`);
    } catch (error) {
      toast.error(error, '保存强调色失败');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="card" data-testid="appearance-card">
      <div className="card-head">
        <div>
          <div className="card-title">外观主题</div>
          <div className="card-sub">主题模式与强调色保存在 config.json 的 appearance 中，点击立即生效（“跟随系统”会随 Windows 的浅色/深色设置切换）。</div>
        </div>
      </div>
      <div className="form-grid">
        <div className="field">
          <span className="field-label">主题模式</span>
          <div className="theme-options">
            {THEME_OPTIONS.map((option) => (
              <button
                key={option.id}
                className={`theme-option ${theme === option.id ? 'active' : ''}`}
                onClick={() => void setTheme(option.id)}
                disabled={busy !== null}
                data-testid={`theme-${option.id}`}
              >
                <ThemePreview variant={option.id} accent={accentHex} />
                <span className="theme-option-name">
                  {option.label}
                  {theme === option.id ? <span>●</span> : null}
                </span>
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <span className="field-label">强调色</span>
          <div className="accent-swatches">
            {ACCENT_OPTIONS.map((option) => (
              <button
                key={option.id}
                className={`accent-swatch ${accent === option.id ? 'active' : ''}`}
                onClick={() => void setAccent(option.id)}
                disabled={busy !== null}
                data-testid={`accent-${option.id}`}
              >
                <span className="accent-dot" style={{ background: option.color }} />
                {option.label}
                {accent === option.id ? <span>✓</span> : null}
              </button>
            ))}
          </div>
          <span className="field-hint">强调色用于主要按钮、选中状态、进度条与品牌标识；红/黄/蓝/紫等语义徽标保持各自的含义。</span>
        </div>
      </div>
    </div>
  );
}

// ------------------------------ 账号 ------------------------------

function AccountCard({
  config,
  updateConfig,
  refreshConfig,
  toast,
}: {
  config: LauncherConfig;
  updateConfig: (patch: ConfigPatch) => Promise<LauncherConfig>;
  refreshConfig: () => Promise<LauncherConfig>;
  toast: ToastApi;
}) {
  const mode = config.account.type;
  const [username, setUsername] = useState(config.account.username);
  const [accounts, setAccounts] = useState<PublicAccount[] | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [clientId, setClientId] = useState(config.auth.msClientId);
  const [busy, setBusy] = useState<string | null>(null);
  const [login, setLogin] = useState<{ flowId: string; info: DeviceLoginStartDTO['info'] } | null>(null);
  const [loginError, setLoginError] = useState<{ message: string; suggestion?: string } | null>(null);
  const [removeTarget, setRemoveTarget] = useState<PublicAccount | null>(null);
  const [copied, setCopied] = useState(false);

  const loadAccounts = useCallback(async () => {
    try {
      const res = await call<{ accounts: PublicAccount[]; activeAccountId: string | null }>('auth.accounts');
      setAccounts(res.accounts);
      setActiveId(res.activeAccountId);
    } catch (error) {
      setAccounts([]);
      toast.error(error, '读取账号列表失败');
    }
  }, [toast]);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);
  useEffect(() => {
    setUsername(config.account.username);
  }, [config.account.username]);
  useEffect(() => {
    setClientId(config.auth.msClientId);
  }, [config.auth.msClientId]);

  const switchMode = async (next: 'offline' | 'microsoft') => {
    if (next === mode) return;
    setBusy('mode');
    try {
      await updateConfig({ account: { type: next } });
      toast.success(next === 'microsoft' ? '已切换为使用 Microsoft 正版账号启动' : '已切换为使用离线账号启动');
    } catch (error) {
      toast.error(error, '切换账号模式失败');
    } finally {
      setBusy(null);
    }
  };

  const saveUsername = async () => {
    setBusy('username');
    try {
      const name = username.trim() || 'Player';
      await updateConfig({ account: { username: name } });
      toast.success(`已保存离线用户名：${name}`);
    } catch (error) {
      toast.error(error, '保存离线用户名失败');
    } finally {
      setBusy(null);
    }
  };

  const saveClientId = async () => {
    setBusy('client');
    try {
      await updateConfig({ auth: { msClientId: clientId.trim() } });
      toast.success(clientId.trim() ? '已保存 Microsoft 应用 Client ID' : '已清空 Microsoft 应用 Client ID');
    } catch (error) {
      toast.error(error, '保存 Client ID 失败');
    } finally {
      setBusy(null);
    }
  };

  const startLogin = async () => {
    if (busy === 'login') return;
    setLoginError(null);
    setCopied(false);
    setBusy('login');
    try {
      const { flowId, info } = await call<DeviceLoginStartDTO>('auth.startDeviceCode');
      setLogin({ flowId, info });
      void call('shell.openExternal', { url: info.verificationUri }).catch(() => undefined);
      try {
        await navigator.clipboard.writeText(info.userCode);
        setCopied(true);
      } catch {
        /* 剪贴板不可用时忽略，用户可手动选择 */
      }
      const account = await call<PublicAccount>('auth.completeLogin', { flowId });
      setLogin(null);
      await refreshConfig(); // 主进程在登录成功后已把 account.type 切换为 microsoft
      await loadAccounts();
      toast.success(`已登录 Microsoft 账号：${account.name}（${account.uuid}），并切换为使用正版账号启动`);
    } catch (error) {
      const info = errorText(error);
      if (info.message.includes('已取消')) {
        setLogin(null);
        setLoginError(null);
      } else {
        setLoginError(info);
        toast.error(error, 'Microsoft 登录失败');
      }
    } finally {
      setBusy(null);
    }
  };

  const cancelLogin = async () => {
    if (!login) return;
    try {
      await call('auth.cancelLogin', { flowId: login.flowId });
    } catch {
      /* ignore */
    }
  };

  const setActive = async (account: PublicAccount) => {
    setBusy(`active-${account.id}`);
    try {
      const res = await call<{ accounts: PublicAccount[]; activeAccountId: string | null }>('auth.setActive', { id: account.id });
      setAccounts(res.accounts);
      setActiveId(res.activeAccountId);
      toast.success(`已将 ${account.name} 设为活跃的 Microsoft 账号`);
    } catch (error) {
      toast.error(error, '切换活跃账号失败');
    } finally {
      setBusy(null);
    }
  };

  const refreshAccount = async (account: PublicAccount) => {
    setBusy(`refresh-${account.id}`);
    try {
      const updated = await call<PublicAccount>('auth.refresh', { id: account.id });
      await loadAccounts();
      toast.success(`已刷新 ${updated.name} 的登录凭据（令牌到期：${formatTime(updated.minecraftTokenExpiresAt)}）`);
    } catch (error) {
      toast.error(error, '刷新凭据失败');
    } finally {
      setBusy(null);
    }
  };

  const removeAccount = async () => {
    if (!removeTarget) return;
    setBusy('remove');
    try {
      const res = await call<{ accounts: PublicAccount[]; activeAccountId: string | null }>('auth.remove', { id: removeTarget.id });
      setAccounts(res.accounts);
      setActiveId(res.activeAccountId);
      toast.info(`已移除账号 ${removeTarget.name}`);
      setRemoveTarget(null);
    } catch (error) {
      toast.error(error, '移除账号失败');
      setRemoveTarget(null);
    } finally {
      setBusy(null);
    }
  };

  const activeAccount = accounts?.find((a) => a.id === activeId) ?? null;
  const summaryBadge =
    mode === 'microsoft' ? (
      <Badge tone={activeAccount ? 'green' : 'amber'}>{activeAccount ? `正版 · ${activeAccount.name}` : '正版 · 未登录'}</Badge>
    ) : (
      <Badge tone="blue">离线 · {config.account.username}</Badge>
    );

  return (
    <div className="card" data-testid="account-card">
      <div className="card-head">
        <div>
          <div className="card-title">账号</div>
          <div className="card-sub">
            离线账号用于本地单机测试；Microsoft 正版账号使用微软官方“设备码”流程登录——密码、手机号、邮箱只在微软官方页面输入，启动器不会接触，也不会保存你的手机号或邮箱。
          </div>
        </div>
        {summaryBadge}
      </div>

      <div className="tab-pills" style={{ marginBottom: 12 }}>
        <button className={`tab-pill ${mode === 'offline' ? 'active' : ''}`} onClick={() => void switchMode('offline')} disabled={busy !== null} data-testid="account-mode-offline">
          离线账号
        </button>
        <button className={`tab-pill ${mode === 'microsoft' ? 'active' : ''}`} onClick={() => void switchMode('microsoft')} disabled={busy !== null} data-testid="account-mode-microsoft">
          Microsoft 正版账号
        </button>
      </div>

      {mode === 'offline' ? (
        <div className="form-grid">
          <div className="inline-row">
            <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="玩家名（3-16 个字符）" maxLength={16} data-testid="account-username" />
            <button className="btn btn-primary" onClick={() => void saveUsername()} disabled={busy !== null || !username.trim()} data-testid="account-save">
              {busy === 'username' ? '保存中…' : '保存离线用户名'}
            </button>
          </div>
          <span className="field-hint">离线 UUID 在启动时由玩家名确定性地生成；离线账号无法使用 Realms 等在线功能，也无法进入正版服务器。</span>
        </div>
      ) : (
        <div className="form-grid">
          <div className="banner banner-info">
            正版登录需要你自己的 <b>Microsoft 应用 Client ID</b>：第三方启动器必须使用自己注册的 Azure 应用（本启动器不内置、不复用他人的 Client ID）。注册免费、约 2 分钟，步骤如下。
          </div>
          <div className="field">
            <span className="field-label">Microsoft 应用 Client ID（Application (client) ID）</span>
            <div className="inline-row">
              <input
                className="input grow"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                placeholder="例如 12345678-1234-1234-1234-1234567890ab"
                data-testid="ms-client-id-input"
              />
              <button className="btn btn-primary" onClick={() => void saveClientId()} disabled={busy !== null} data-testid="save-ms-client-id">
                {busy === 'client' ? '保存中…' : '保存'}
              </button>
            </div>
            <span className="field-hint">也支持环境变量 LUMEN_MS_CLIENT_ID（优先级高于此处配置）。</span>
          </div>
          <details className="help-details">
            <summary>如何获取 Client ID？（Azure 免费注册应用）</summary>
            <ol>
              <li>
                打开{' '}
                <a className="link" onClick={() => void call('shell.openExternal', { url: 'https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade' })}>
                  Azure 门户 → 应用注册
                </a>
                （用任意 Microsoft 账户登录即可，无需订阅）。
              </li>
              <li>点击“新注册”，名称任填（如 Lumen Launcher）；“受支持的账户类型”选择包含个人 Microsoft 账户的选项（推荐“仅个人 Microsoft 账户”）。</li>
              <li>重定向 URI 留空，点击“注册”。</li>
              <li>进入应用的“身份验证”页，找到“高级设置 → 允许公共客户端流”，设为“是”并保存。</li>
              <li>在应用“概述”页复制“应用程序(客户端) ID”，粘贴到上面的输入框并保存。</li>
            </ol>
            <div className="inline-row">
              <button
                className="btn btn-small"
                onClick={() => void call('shell.openExternal', { url: 'https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade' }).catch((e) => toast.error(e))}
              >
                打开 Azure 应用注册页面
              </button>
              <span className="field-hint">详细图文说明见仓库 docs/MSA_LOGIN.md。</span>
            </div>
          </details>

          <div className="inline-row" style={{ justifyContent: 'space-between' }}>
            <div className="sub-title" style={{ margin: 0 }}>
              已登录的 Microsoft 账号（{accounts?.length ?? 0}）
            </div>
            <div className="inline-row">
              <button className="btn btn-small" onClick={() => void loadAccounts()} disabled={busy !== null}>
                刷新列表
              </button>
              <button className="btn btn-primary" onClick={() => void startLogin()} disabled={busy !== null} data-testid="ms-login-btn">
                {busy === 'login' && !login ? '正在获取设备码…' : '使用 Microsoft 登录'}
              </button>
            </div>
          </div>

          {accounts === null ? (
            <Spinner label="读取账号…" />
          ) : accounts.length === 0 ? (
            <div className="muted small">还没有登录的 Microsoft 账号。点击“使用 Microsoft 登录”，在浏览器中输入设备码并用你的 Microsoft 账户完成登录即可。</div>
          ) : (
            <div className="account-list" data-testid="account-list">
              {accounts.map((account) => {
                const isActive = account.id === activeId;
                const isCurrentLaunch = mode === 'microsoft' && isActive;
                return (
                  <div className={`account-card-item ${isActive ? 'active' : ''}`} key={account.id} data-testid={`account-item-${account.name}`}>
                    <div className="account-main">
                      <div className="account-avatar">{account.name.slice(0, 1).toUpperCase()}</div>
                      <div>
                        <div className="account-name-line">
                          <span data-testid="account-item-name">{account.name}</span>
                          {isCurrentLaunch ? <Badge tone="green">当前启动账号</Badge> : isActive ? <Badge tone="blue">活跃账号</Badge> : null}
                          <Badge tone="purple">正版已验证</Badge>
                        </div>
                        <div className="account-meta">
                          UUID <span className="mono">{account.uuid}</span>
                          {account.xuid ? ` · XUID ${account.xuid}` : ''}
                        </div>
                        <div className="account-meta">
                          最近登录 {formatTime(account.lastLoginAt)}
                          {account.minecraftTokenExpiresAt ? ` · 令牌到期 ${formatTime(account.minecraftTokenExpiresAt)}` : ''}
                        </div>
                      </div>
                    </div>
                    <div className="inline-row">
                      {!isActive ? (
                        <button className="btn btn-small" onClick={() => void setActive(account)} disabled={busy !== null}>
                          设为活跃
                        </button>
                      ) : null}
                      <button className="btn btn-small" onClick={() => void refreshAccount(account)} disabled={busy !== null}>
                        {busy === `refresh-${account.id}` ? '刷新中…' : '刷新凭据'}
                      </button>
                      <button className="btn btn-small btn-ghost-danger" onClick={() => setRemoveTarget(account)} disabled={busy !== null}>
                        移除
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {accounts !== null && accounts.length > 0 && !activeAccount ? (
            <div className="banner banner-warn">还没有设置活跃账号：请在上面的列表中点击“设为活跃”，或重新登录。</div>
          ) : null}
          {accounts !== null && accounts.length > 0 && activeAccount && mode === 'microsoft' ? (
            <div className="banner banner-soft">
              启动游戏时将使用正版账号 <b>{activeAccount.name}</b>（UUID {activeAccount.uuid}）。访问令牌临近过期时会自动用保存的刷新令牌续期；若凭据被撤销，会提示重新登录。
            </div>
          ) : null}
        </div>
      )}

      {login ? (
        <Modal
          title="使用 Microsoft 登录（设备码）"
          width={540}
          onClose={() => void cancelLogin()}
          footer={
            loginError ? (
              <>
                <button
                  className="btn"
                  onClick={() => {
                    setLogin(null);
                    setLoginError(null);
                  }}
                  data-testid="device-close"
                >
                  关闭
                </button>
                <button className="btn btn-primary" onClick={() => void startLogin()} disabled={busy === 'login'} data-testid="device-retry">
                  {busy === 'login' ? '正在获取设备码…' : '重试'}
                </button>
              </>
            ) : (
              <button className="btn" onClick={() => void cancelLogin()} data-testid="device-cancel">
                取消登录
              </button>
            )
          }
        >
          <div className="form-grid" data-testid="device-code-modal">
            {loginError ? (
              <div className="banner banner-warn" data-testid="device-login-error">
                <b>登录失败：</b>
                {loginError.message}
                {loginError.suggestion ? (
                  <>
                    <br />
                    建议：{loginError.suggestion}
                  </>
                ) : null}
              </div>
            ) : (
              <>
                <ol className="device-steps">
                  <li>
                    在浏览器中打开 <span className="mono">{login.info.verificationUri}</span>（已尝试自动打开；如果没有弹出，请点击下方按钮）。
                  </li>
                  <li>输入下面的设备码{copied ? '（已尝试复制到剪贴板）' : ''}：</li>
                </ol>
                <div className="device-code-box" data-testid="device-user-code">
                  {login.info.userCode}
                </div>
                <div className="inline-row">
                  <button
                    className="btn btn-primary"
                    onClick={() => void call('shell.openExternal', { url: login.info.verificationUri }).catch((e) => toast.error(e))}
                    data-testid="device-open-link"
                  >
                    打开 Microsoft 登录页面
                  </button>
                  <button
                    className="btn"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(login.info.userCode);
                        setCopied(true);
                        toast.success('已复制设备码');
                      } catch {
                        toast.push({ kind: 'error', message: '复制失败，请手动选择上方设备码复制' });
                      }
                    }}
                  >
                    复制设备码
                  </button>
                </div>
                <div className="banner banner-info">
                  用你要登录的 Microsoft 账户在微软官方页面登录并同意授权即可（密码不会经过本启动器）。授权完成后窗口会自动继续；设备码约 {Math.round(login.info.expiresInSeconds / 60)} 分钟内有效。
                </div>
                <div data-testid="device-waiting">
                  <Spinner label="等待你在浏览器中完成 Microsoft 登录…" />
                </div>
              </>
            )}
          </div>
        </Modal>
      ) : null}

      {removeTarget ? (
        <ConfirmDialog
          title="移除 Microsoft 账号"
          danger
          confirmLabel="确认移除"
          busy={busy === 'remove'}
          message={
            <>
              确认移除账号「{removeTarget.name}」（{removeTarget.uuid}）？仅删除本地保存的登录凭据（accounts.json 中对应条目），不会影响你的 Microsoft 账户或游戏存档。
            </>
          }
          onConfirm={() => void removeAccount()}
          onCancel={() => setRemoveTarget(null)}
        />
      ) : null}
    </div>
  );
}

// ------------------------------ 目录与下载 ------------------------------

function DirectoriesCard({
  appInfo,
  config,
  updateConfig,
  onConfigReplaced,
  progressMap,
  toast,
}: {
  appInfo: AppInfo;
  config: LauncherConfig;
  updateConfig: (patch: ConfigPatch) => Promise<LauncherConfig>;
  onConfigReplaced: (config: LauncherConfig) => void;
  progressMap: Record<string, JobProgress>;
  toast: ToastApi;
}) {
  const [dataDirOpen, setDataDirOpen] = useState(false);
  const [libraryDirOpen, setLibraryDirOpen] = useState(false);
  const [resetLibrary, setResetLibrary] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const libraryRoot = config.libraryDir ?? joinPath(appInfo.dataDir, 'library');

  const confirmResetLibrary = async () => {
    setResetBusy(true);
    try {
      const res = await call<SwitchLibraryDirResultDTO>('library.switchDir', { newDir: null, migrate: true, jobId: `libreset-${newJobId()}` });
      onConfigReplaced(res.config);
      toast.success(`资源库目录已恢复默认（<数据目录>/library）${res.migrated ? `，迁移 ${res.files} 个文件` : ''}`);
      setResetLibrary(false);
    } catch (error) {
      toast.error(error, '恢复默认资源库目录失败');
      setResetLibrary(false);
    } finally {
      setResetBusy(false);
    }
  };

  return (
    <div className="card" data-testid="directories-card">
      <div className="card-head">
        <div>
          <div className="card-title">目录与下载</div>
          <div className="card-sub">可以更改启动器数据目录（迁移或切换）与资源库目录（单独放到其它磁盘）；单个配置的游戏目录（实例目录）在对应配置页的“游戏与加载器”中修改。</div>
        </div>
      </div>
      <div className="form-grid">
        <div className="field">
          <span className="field-label">数据目录（配置、账号、Profile、实例、资源库、服务端）</span>
          <div className="dir-row">
            <div className="dir-path" data-testid="data-dir-path">
              {appInfo.dataDir}
            </div>
            <button className="btn btn-small" onClick={() => void call('shell.openPath', { path: appInfo.dataDir }).catch((e) => toast.error(e))}>
              打开
            </button>
            <button className="btn btn-small btn-primary" onClick={() => setDataDirOpen(true)} data-testid="change-data-dir-btn">
              更改目录…
            </button>
          </div>
        </div>
        <div className="field">
          <span className="field-label">资源库目录（按内容寻址的不可变对象存储）</span>
          <div className="dir-row">
            <div className="dir-path" data-testid="library-dir-path">
              {libraryRoot}
              {config.libraryDir ? '' : '（默认）'}
            </div>
            {config.libraryDir ? (
              <button className="btn btn-small" onClick={() => void call('shell.openPath', { path: libraryRoot }).catch((e) => toast.error(e))}>
                打开
              </button>
            ) : null}
            <button className="btn btn-small btn-primary" onClick={() => setLibraryDirOpen(true)} data-testid="change-library-dir-btn">
              更改目录…
            </button>
            {config.libraryDir ? (
              <button className="btn btn-small" onClick={() => setResetLibrary(true)} data-testid="reset-library-dir-btn">
                恢复默认
              </button>
            ) : null}
          </div>
          {config.experimentalSharedStorage && config.sharedStorageMethod === 'hardlink' ? (
            <span className="field-hint">提示：当前共享方式为硬链接（要求资源库与实例在同一分区）；把资源库迁到其它磁盘后，旧实例会在下次启动前按策略重新物化。</span>
          ) : null}
        </div>
        <DownloadConcurrencyRow
          config={config}
          onSave={async (n) => {
            try {
              await updateConfig({ download: { concurrency: n } });
              toast.success(`已保存下载并发数：${n}`);
            } catch (error) {
              toast.error(error, '保存失败');
            }
          }}
        />
        <div className="inline-row">
          <span className="muted small">
            版本 Lumen Launcher v{appInfo.version} · 平台 {appInfo.platform}（{appInfo.runtimePlatformKey}）· 实例默认位于 <span className="mono">{joinPath(appInfo.dataDir, 'instances')}</span>
          </span>
        </div>
      </div>

      {dataDirOpen ? <DataDirModal appInfo={appInfo} progressMap={progressMap} toast={toast} onClose={() => setDataDirOpen(false)} /> : null}
      {libraryDirOpen ? (
        <LibraryDirModal
          currentRoot={libraryRoot}
          dataDir={appInfo.dataDir}
          progressMap={progressMap}
          toast={toast}
          onClose={() => setLibraryDirOpen(false)}
          onSwitched={(nextConfig, res) => {
            onConfigReplaced(nextConfig);
            setLibraryDirOpen(false);
            toast.success(`资源库目录已切换${res.migrated ? `（迁移 ${res.files} 个文件，${(res.bytes / 1048576).toFixed(1)} MB）` : '（未迁移，新目录若为空需重新下载或手动复制）'}`);
          }}
        />
      ) : null}
      {resetLibrary ? (
        <ConfirmDialog
          title="恢复默认资源库目录"
          busy={resetBusy}
          confirmLabel="迁移并恢复默认"
          message={
            <>
              将把资源库内容迁移（复制）回默认目录 <span className="mono">{joinPath(appInfo.dataDir, 'library')}</span> 并恢复默认设置；旧资源库目录中的文件不会被删除。
            </>
          }
          onConfirm={() => void confirmResetLibrary()}
          onCancel={() => setResetLibrary(false)}
        />
      ) : null}
    </div>
  );
}

function DataDirModal({ appInfo, progressMap, toast, onClose }: { appInfo: AppInfo; progressMap: Record<string, JobProgress>; toast: ToastApi; onClose: () => void }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [migrate, setMigrate] = useState(true);
  const [busy, setBusy] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<{ message: string; suggestion?: string } | null>(null);
  const progress = jobId ? progressMap[jobId] : undefined;

  const choose = async () => {
    try {
      const dir = await call<string | null>('dialog.pickDirectory', { title: '选择新的数据目录', defaultPath: appInfo.dataDir });
      if (dir) setPicked(dir);
    } catch (e) {
      toast.error(e, '选择目录失败');
    }
  };

  const confirm = async () => {
    if (!picked || busy) return;
    setBusy(true);
    setError(null);
    const id = `datadir-${newJobId()}`;
    setJobId(id);
    try {
      const res = await call<SwitchDataDirResultDTO>('app.switchDataDir', { newDir: picked, migrate, jobId: id });
      toast.success(`数据目录已切换${res.migrated ? `（迁移 ${res.files} 个文件）` : ''}，正在重新加载…`);
      window.setTimeout(() => window.location.reload(), 600);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Modal
      title="更改数据目录"
      width={600}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={() => void confirm()} disabled={!picked || busy} data-testid="confirm-data-dir-btn">
            {busy ? '正在切换…' : '确认切换并重新加载'}
          </button>
        </>
      }
    >
      <div className="form-grid" data-testid="data-dir-modal">
        <div className="field">
          <span className="field-label">当前数据目录</span>
          <div className="picked-path">{appInfo.dataDir}</div>
        </div>
        <div className="field">
          <span className="field-label">新的数据目录</span>
          <div className="inline-row">
            <button className="btn" onClick={() => void choose()} disabled={busy} data-testid="pick-data-dir-btn">
              选择文件夹…
            </button>
            {picked ? (
              <div className="picked-path grow" data-testid="picked-data-dir">
                {picked}
              </div>
            ) : (
              <span className="muted small">尚未选择（不能选择当前数据目录的上级或子目录）</span>
            )}
          </div>
        </div>
        <label className="radio-line checkbox-big">
          <input type="checkbox" checked={migrate} onChange={(e) => setMigrate(e.target.checked)} disabled={busy} data-testid="data-dir-migrate" />
          <span>同时迁移现有数据到新目录（复制 config/accounts/profiles/library/instances/meta/servers 等全部内容；旧目录不会被删除）。不勾选则新目录以空配置开始，原数据保留在原目录。</span>
        </label>
        {progress ? <ProgressBar progress={progress} /> : null}
        {error ? (
          <div className="banner banner-warn">
            {error.message}
            {error.suggestion ? `（${error.suggestion}）` : ''}
          </div>
        ) : null}
        <div className="banner banner-info">切换成功后启动器界面会自动重新加载；下次启动应用时会记住新的数据目录（指针保存在应用配置目录的 launcher-location.json 中）。</div>
      </div>
    </Modal>
  );
}

function LibraryDirModal({
  currentRoot,
  dataDir,
  progressMap,
  toast,
  onClose,
  onSwitched,
}: {
  currentRoot: string;
  dataDir: string;
  progressMap: Record<string, JobProgress>;
  toast: ToastApi;
  onClose: () => void;
  onSwitched: (config: LauncherConfig, res: SwitchLibraryDirResultDTO) => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const [migrate, setMigrate] = useState(true);
  const [busy, setBusy] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<{ message: string; suggestion?: string } | null>(null);
  const progress = jobId ? progressMap[jobId] : undefined;

  const choose = async () => {
    try {
      const dir = await call<string | null>('dialog.pickDirectory', { title: '选择新的资源库目录', defaultPath: currentRoot });
      if (dir) setPicked(dir);
    } catch (e) {
      toast.error(e, '选择目录失败');
    }
  };

  const confirm = async () => {
    if (!picked || busy) return;
    setBusy(true);
    setError(null);
    const id = `libdir-${newJobId()}`;
    setJobId(id);
    try {
      const res = await call<SwitchLibraryDirResultDTO>('library.switchDir', { newDir: picked, migrate, jobId: id });
      onSwitched(res.config, res);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <Modal
      title="更改资源库目录"
      width={600}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" onClick={() => void confirm()} disabled={!picked || busy} data-testid="confirm-library-dir-btn">
            {busy ? '正在切换…' : '确认切换资源库目录'}
          </button>
        </>
      }
    >
      <div className="form-grid" data-testid="library-dir-modal">
        <div className="field">
          <span className="field-label">当前资源库目录</span>
          <div className="picked-path">{currentRoot}</div>
        </div>
        <div className="field">
          <span className="field-label">新的资源库目录</span>
          <div className="inline-row">
            <button className="btn" onClick={() => void choose()} disabled={busy} data-testid="pick-library-dir-btn">
              选择文件夹…
            </button>
            {picked ? (
              <div className="picked-path grow" data-testid="picked-library-dir">
                {picked}
              </div>
            ) : (
              <span className="muted small">尚未选择（不能选择当前资源库目录的子目录）</span>
            )}
          </div>
        </div>
        <label className="radio-line checkbox-big">
          <input type="checkbox" checked={migrate} onChange={(e) => setMigrate(e.target.checked)} disabled={busy} data-testid="library-dir-migrate" />
          <span>迁移现有资源库（把 library 下的对象/索引/使用计数复制到新目录，推荐；旧目录不会被删除）。不勾选则直接切换，新目录为空时后续安装/启动会重新下载对象。</span>
        </label>
        {progress ? <ProgressBar progress={progress} /> : null}
        {error ? (
          <div className="banner banner-warn">
            {error.message}
            {error.suggestion ? `（${error.suggestion}）` : ''}
          </div>
        ) : null}
        <div className="banner banner-info">
          资源库目录记录在 <span className="mono">{joinPath(dataDir, 'config.json')}</span> 的 libraryDir 中；默认是 <span className="mono">{joinPath(dataDir, 'library')}</span>。
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------ 下载源 ------------------------------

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
        <input className="input grow" type="password" value={value} onChange={(e) => setValue(e.target.value)} placeholder="$2a$10$...（CurseForge API Key）" data-testid="curseforge-key-input" />
        <button className="btn btn-primary" onClick={() => onSave(value.trim())} disabled={busy} data-testid="curseforge-key-save">
          {busy ? '保存中…' : '保存'}
        </button>
      </div>
    </div>
  );
}

// ------------------------------ 实验性共享存储 ------------------------------

function ExperimentalStorageCard({
  config,
  updateConfig,
  toast,
}: {
  config: LauncherConfig;
  updateConfig: (patch: ConfigPatch) => Promise<LauncherConfig>;
  toast: ToastApi;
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
          <div className="card-sub">关闭时，所有配置始终使用“复制”策略。开启后，可选择“共享只读对象（硬链接/符号链接）”物化策略，让多个实例共享资源库中的只读对象以节省磁盘。</div>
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

// ------------------------------ Java ------------------------------

function JavaCard({
  config,
  updateConfig,
  toast,
}: {
  config: LauncherConfig;
  updateConfig: (patch: ConfigPatch) => Promise<LauncherConfig>;
  toast: ToastApi;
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
              <div className="muted small">尚未下载任何运行时（首次启动需要时会自动下载，也可运行 lumen java provision）。</div>
            ) : (
              <div className="java-list">
                {runtimes.map((rt) => (
                  <div className="java-item" key={rt.dir}>
                    <Badge tone="purple">Java {rt.majorVersion}</Badge>
                    <span className="mono">
                      {rt.component} {rt.versionName}
                    </span>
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

function DownloadConcurrencyRow({ config, onSave }: { config: LauncherConfig; onSave: (n: number) => void | Promise<void> }) {
  const [value, setValue] = useState(String(config.download.concurrency));
  useEffect(() => {
    setValue(String(config.download.concurrency));
  }, [config.download.concurrency]);
  const parsed = Number(value);
  const valid = Number.isInteger(parsed) && parsed >= 1 && parsed <= 64;
  return (
    <div className="inline-row">
      <label className="field-label" style={{ marginRight: 8 }}>
        下载并发数（1–64，当前 {config.download.concurrency}）
      </label>
      <input className="input" type="number" min={1} max={64} value={value} onChange={(e) => setValue(e.target.value)} style={{ width: 100 }} data-testid="download-concurrency" />
      <button className="btn btn-primary btn-small" onClick={() => void onSave(parsed)} disabled={!valid}>
        保存
      </button>
      {!valid ? <span className="field-hint field-hint-error">请输入 1 到 64 之间的整数</span> : null}
    </div>
  );
}
