import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppInfo, JobProgress, LumenEvent, ServerProcessInfo } from '../shared/api';
import type { LaunchState, LaunchStateInfo, LauncherConfig, ConfigPatch } from '@lumen/core';
import { call, onEvent } from './lib';
import { setUiLanguage } from './i18n';
import { ToastContext, ToastStack, makeToastApi, type ToastItem } from './ui';
import { ProfilesPage } from './pages/ProfilesPage';
import { ServersPage } from './pages/ServersPage';
import { LibraryPage } from './pages/LibraryPage';
import { SettingsPage } from './pages/SettingsPage';

type PageId = 'profiles' | 'servers' | 'library' | 'settings';

export interface LaunchRuntime {
  state?: LaunchState;
  info?: LaunchStateInfo;
  logs: string[];
}

export interface ServerRuntime {
  state?: ServerProcessInfo['state'];
  info?: ServerProcessInfo;
  logs: string[];
}

const NAV_ITEMS: { id: PageId; label: string; icon: string }[] = [
  { id: 'profiles', label: '游戏配置', icon: 'M4 5h16v4H4zM4 11h16v4H4zM4 17h10v3H4z' },
  { id: 'servers', label: '服务端', icon: 'M5 4h14a1 1 0 0 1 1 1v5H4V5a1 1 0 0 1 1-1zm-1 9h16v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-6zm3-6h2v1H7V7zm0 9h2v1H7v-1z' },
  { id: 'library', label: '资源库', icon: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z' },
  { id: 'settings', label: '设置', icon: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm9 4-2 .9-.5 1.2 1 1.9-1.4 1.4-1.9-1-1.2.5-.9 2h-2l-.9-2-1.2-.5-1.9 1-1.4-1.4 1-1.9-.5-1.2L4 12l2-.9.5-1.2-1-1.9 1.4-1.4 1.9 1 1.2-.5.9-2h2l.9 2 1.2.5 1.9-1 1.4 1.4-1 1.9.5 1.2z' },
];

export function App() {
  const [page, setPage] = useState<PageId>('profiles');
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [config, setConfig] = useState<LauncherConfig | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [progressMap, setProgressMap] = useState<Record<string, JobProgress>>({});
  const [launchRuntime, setLaunchRuntime] = useState<Record<string, LaunchRuntime>>({});
  const [serverRuntime, setServerRuntime] = useState<Record<string, ServerRuntime>>({});
  const [runningIds, setRunningIds] = useState<string[]>([]);
  const toastIdRef = useRef(1);

  const pushToast = useCallback((toast: Omit<ToastItem, 'id'>) => {
    const id = toastIdRef.current++;
    setToasts((prev) => [...prev.slice(-4), { ...toast, id }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, toast.kind === 'error' ? 12000 : 5000);
  }, []);
  const toastApi = useMemo(() => makeToastApi(pushToast), [pushToast]);

  const refreshRunning = useCallback(async () => {
    try {
      setRunningIds(await call<string[]>('profiles.running'));
    } catch {
      /* 忽略 */
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [info, cfg, runningServers] = await Promise.all([
          call<AppInfo>('app.info'),
          call<LauncherConfig>('config.get'),
          call<ServerProcessInfo[]>('servers.running').catch(() => [] as ServerProcessInfo[]),
        ]);
        if (cancelled) return;
        setAppInfo(info);
        setConfig(cfg);
        if (runningServers.length > 0) {
          setServerRuntime((prev) => {
            const next = { ...prev };
            for (const serverInfo of runningServers) {
              next[serverInfo.serverId] = {
                state: serverInfo.state,
                info: serverInfo,
                logs: serverInfo.recentLogs ?? [],
              };
            }
            return next;
          });
        }
        await refreshRunning();
      } catch (error) {
        if (!cancelled) setBootError(error instanceof Error ? error.message : String(error));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshRunning]);

  useEffect(() => {
    const off = onEvent((event: LumenEvent) => {
      if (event.type === 'progress') {
        const jobId = event.jobId ?? 'default';
        setProgressMap((prev) => ({ ...prev, [jobId]: event.progress }));
      } else if (event.type === 'launch-log') {
        setLaunchRuntime((prev) => {
          const current = prev[event.profileId] ?? { logs: [] };
          const logs = [...current.logs, event.line];
          if (logs.length > 600) logs.splice(0, logs.length - 600);
          return { ...prev, [event.profileId]: { ...current, logs } };
        });
      } else if (event.type === 'launch-state') {
        setLaunchRuntime((prev) => {
          const current = prev[event.profileId] ?? { logs: [] };
          return { ...prev, [event.profileId]: { ...current, state: event.state, info: event.info } };
        });
        if (event.state === 'running') {
          setRunningIds((prev) => (prev.includes(event.profileId) ? prev : [...prev, event.profileId]));
        } else if (event.state === 'exited' || event.state === 'failed') {
          setRunningIds((prev) => prev.filter((id) => id !== event.profileId));
        }
      } else if (event.type === 'server-log') {
        setServerRuntime((prev) => {
          const current = prev[event.serverId] ?? { logs: [] };
          const logs = [...current.logs, event.line];
          if (logs.length > 800) logs.splice(0, logs.length - 800);
          return { ...prev, [event.serverId]: { ...current, logs } };
        });
      } else if (event.type === 'server-state') {
        setServerRuntime((prev) => {
          const current = prev[event.serverId] ?? { logs: [] };
          return { ...prev, [event.serverId]: { ...current, state: event.info.state, info: event.info } };
        });
      }
    });
    return off;
  }, []);

  const updateConfig = useCallback(async (patch: ConfigPatch): Promise<LauncherConfig> => {
    const next = await call<LauncherConfig>('config.update', { patch });
    setConfig(next);
    return next;
  }, []);

  const refreshConfig = useCallback(async (): Promise<LauncherConfig> => {
    const next = await call<LauncherConfig>('config.get');
    setConfig(next);
    return next;
  }, []);

  // 应用界面语言（默认英文；可切换中文并持久化在 config.json）
  useEffect(() => {
    setUiLanguage(config?.language === 'zh' ? 'zh' : 'en');
  }, [config?.language]);

  // 应用外观主题：data-theme（dark/light，system 跟随系统）+ data-accent（强调色）
  const themeMode = config?.appearance.theme ?? 'dark';
  const accentColor = config?.appearance.accent ?? 'emerald';
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: light)');
    const apply = () => {
      const effective = themeMode === 'system' ? (media.matches ? 'light' : 'dark') : themeMode;
      document.documentElement.dataset.theme = effective;
      document.documentElement.dataset.accent = accentColor;
    };
    apply();
    if (themeMode === 'system') {
      media.addEventListener('change', apply);
      return () => media.removeEventListener('change', apply);
    }
    return undefined;
  }, [themeMode, accentColor]);

  const clearLaunchRuntime = useCallback((profileId: string) => {
    setLaunchRuntime((prev) => {
      const next = { ...prev };
      delete next[profileId];
      return next;
    });
  }, []);

  if (bootError) {
    return (
      <div className="boot-screen">
        <div className="boot-card">
          <h1>Lumen Launcher 启动失败</h1>
          <p>{bootError}</p>
        </div>
      </div>
    );
  }
  if (!appInfo || !config) {
    return (
      <div className="boot-screen">
        <div className="boot-card">
          <h1>Lumen Launcher</h1>
          <p>正在加载启动器数据…</p>
        </div>
      </div>
    );
  }

  const mirrorLabel = appInfo.mirrors.find((m) => m.id === config.mirror)?.label ?? config.mirror;

  return (
    <ToastContext.Provider value={toastApi}>
      <div className="app-shell">
        <aside className="sidebar">
          <div className="brand">
            <div className="brand-mark">L</div>
            <div>
              <div className="brand-name">Lumen</div>
              <div className="brand-sub">Minecraft 启动器</div>
            </div>
          </div>
          <nav className="nav">
            {NAV_ITEMS.map((item) => (
              <button
                key={item.id}
                className={`nav-btn ${page === item.id ? 'active' : ''}`}
                onClick={() => setPage(item.id)}
                data-testid={`nav-${item.id}`}
              >
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                  <path d={item.icon} fill="currentColor" />
                </svg>
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
          <div className="sidebar-footer">
            <div className="side-chip" title="当前下载源（可在设置中切换）">
              <span className="side-chip-label">下载源</span>
              <span className="side-chip-value">{mirrorLabel}</span>
            </div>
            {config.experimentalSharedStorage ? (
              <div className="side-chip side-chip-warn" data-testid="experimental-badge">
                <span className="side-chip-label">实验性</span>
                <span className="side-chip-value">共享存储已开启</span>
              </div>
            ) : null}
            <div className="version-line">v{appInfo.version} · {appInfo.runtimePlatformKey}</div>
          </div>
        </aside>
        <main className="main">
          {page === 'profiles' ? (
            <ProfilesPage
              appInfo={appInfo}
              config={config}
              progressMap={progressMap}
              launchRuntime={launchRuntime}
              runningIds={runningIds}
              refreshRunning={refreshRunning}
              clearLaunchRuntime={clearLaunchRuntime}
            />
          ) : null}
          {page === 'servers' ? <ServersPage progressMap={progressMap} serverRuntime={serverRuntime} /> : null}
          {page === 'library' ? <LibraryPage progressMap={progressMap} /> : null}
          {page === 'settings' ? (
            <SettingsPage
              appInfo={appInfo}
              config={config}
              updateConfig={updateConfig}
              refreshConfig={refreshConfig}
              onConfigReplaced={setConfig}
              progressMap={progressMap}
            />
          ) : null}
        </main>
      </div>
      <ToastStack
        toasts={toasts}
        onDismiss={(id) => {
          setToasts((prev) => prev.filter((t) => t.id !== id));
        }}
      />
    </ToastContext.Provider>
  );
}
