import { useState } from 'react';
import type { ServerDetails } from '../../shared/api';
import { call } from '../lib';
import { Modal, useToast } from '../ui';

function parseInteger(raw: string, label: string, min: number, max: number): number {
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) throw new Error(`${label}必须是整数`);
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${label}必须在 ${min}–${max} 之间`);
  return value;
}

export function ServerConfigDialog({
  server,
  running,
  onClose,
  onSaved,
}: {
  server: ServerDetails;
  running: boolean;
  onClose: () => void;
  onSaved: (updated: ServerDetails) => Promise<void>;
}) {
  const toast = useToast();
  const p = server.properties;
  const [motd, setMotd] = useState(p.motd);
  const [port, setPort] = useState(String(p.port));
  const [onlineMode, setOnlineMode] = useState(p.onlineMode);
  const [maxPlayers, setMaxPlayers] = useState(String(p.maxPlayers));
  const [viewDistance, setViewDistance] = useState(String(p.viewDistance));
  const [simulationDistance, setSimulationDistance] = useState(String(p.simulationDistance));
  const [difficulty, setDifficulty] = useState(p.difficulty);
  const [gamemode, setGamemode] = useState(p.gamemode);
  const [pvp, setPvp] = useState(p.pvp);
  const [whiteList, setWhiteList] = useState(p.whiteList);
  const [enforceWhitelist, setEnforceWhitelist] = useState(p.enforceWhitelist);
  const [allowFlight, setAllowFlight] = useState(p.allowFlight);
  const [enableCommandBlock, setEnableCommandBlock] = useState(p.enableCommandBlock);
  const [spawnProtection, setSpawnProtection] = useState(String(p.spawnProtection));
  const [minMemory, setMinMemory] = useState(String(server.java.minMemoryMb));
  const [maxMemory, setMaxMemory] = useState(String(server.java.maxMemoryMb));
  const [saving, setSaving] = useState(false);
  const disabled = saving || running;

  const previewMin = Number.isInteger(Number(minMemory)) && Number(minMemory) >= 128 ? Number(minMemory) : server.java.minMemoryMb;
  const previewMax = Number.isInteger(Number(maxMemory)) && Number(maxMemory) >= 256 ? Number(maxMemory) : server.java.maxMemoryMb;
  const mem = `-Xms${previewMin}M -Xmx${previewMax}M`;
  const launch = server.launch;
  const commandPreview =
    launch.kind === 'jar'
      ? `java ${mem} -jar ${launch.jarFile} nogui`
      : `java ${mem} @user_jvm_args.txt @${launch.winArgsFile} nogui` + (launch.unixArgsFile ? `（Linux/macOS 使用 @${launch.unixArgsFile}）` : '');

  const submit = async () => {
    let parsed: {
      port: number;
      maxPlayers: number;
      viewDistance: number;
      simulationDistance: number;
      spawnProtection: number;
      minMemoryMb: number;
      maxMemoryMb: number;
    };
    try {
      const motdValue = motd.trim();
      if (!motdValue) throw new Error('MOTD 不能为空');
      if (motdValue.length > 200 || /[\r\n]/.test(motdValue)) throw new Error('MOTD 不能包含换行，长度不能超过 200 个字符');
      parsed = {
        port: parseInteger(port, '端口', 1, 65535),
        maxPlayers: parseInteger(maxPlayers, '最大人数', 1, 2000),
        viewDistance: parseInteger(viewDistance, '显示距离', 3, 32),
        simulationDistance: parseInteger(simulationDistance, '模拟距离', 3, 32),
        spawnProtection: parseInteger(spawnProtection, '出生点保护', 0, 1000),
        minMemoryMb: parseInteger(minMemory, '最小内存（MB）', 128, 131072),
        maxMemoryMb: parseInteger(maxMemory, '最大内存（MB）', 256, 262144),
      };
      if (parsed.minMemoryMb > parsed.maxMemoryMb) throw new Error('最小内存不能大于最大内存');
    } catch (error) {
      toast.error(error, '保存服务器配置失败');
      return;
    }
    setSaving(true);
    try {
      const updated = await call<ServerDetails>('servers.updateConfig', {
        id: server.id,
        patch: {
          properties: {
            port: parsed.port,
            motd: motd.trim(),
            onlineMode,
            maxPlayers: parsed.maxPlayers,
            viewDistance: parsed.viewDistance,
            simulationDistance: parsed.simulationDistance,
            difficulty,
            gamemode,
            pvp,
            whiteList,
            enforceWhitelist,
            allowFlight,
            enableCommandBlock,
            spawnProtection: parsed.spawnProtection,
          },
          java: { minMemoryMb: parsed.minMemoryMb, maxMemoryMb: parsed.maxMemoryMb },
        },
      });
      await onSaved(updated);
    } catch (error) {
      toast.error(error, '保存服务器配置失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={`服务器配置：${server.name}`}
      width={760}
      onClose={saving ? () => undefined : onClose}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button className="btn btn-primary" onClick={() => void submit()} disabled={disabled} data-testid="server-config-save">
            {saving ? '正在保存…' : '保存配置'}
          </button>
        </>
      }
    >
      <div className="form-grid">
        {running ? (
          <div className="banner banner-warn" data-testid="server-config-running-warning">
            服务端正在运行中，无法修改配置。请先在服务端卡片点击“停止服务器…”，再保存配置（运行中的服务端退出时可能覆盖 server.properties；内存等启动参数也需重启后生效）。
          </div>
        ) : (
          <div className="banner banner-info">
            保存后会修改 <span className="mono">server.properties</span>（端口 / 正版验证 / 人数 / 距离 / 难度等）与 <span className="mono">server.json</span> 中的内存配置；内存设置会用于下次启动命令的 <span className="mono">-Xms / -Xmx</span>。配置文件中的其它键（如 level-type、level-name 等）会原样保留。
          </div>
        )}

        <div className="form-section-title">基本设置</div>
        <div className="form-row-2">
          <label className="field">
            <span className="field-label">MOTD（服务器列表显示的名称）</span>
            <input className="input" value={motd} onChange={(e) => setMotd(e.target.value)} disabled={disabled} data-testid="server-config-motd" />
          </label>
          <label className="field">
            <span className="field-label">端口（server-port，1–65535）</span>
            <input className="input" type="number" value={port} onChange={(e) => setPort(e.target.value)} disabled={disabled} data-testid="server-config-port" />
            <span className="field-hint">主世界目录：<span className="mono">{server.levelName}</span>（level-name 不在界面中修改，以免误切换世界目录）</span>
          </label>
        </div>
        <div className="form-row-2">
          <label className="field">
            <span className="field-label">最大人数（max-players，1–2000）</span>
            <input className="input" type="number" value={maxPlayers} onChange={(e) => setMaxPlayers(e.target.value)} disabled={disabled} data-testid="server-config-max-players" />
          </label>
          <label className="field">
            <span className="field-label">显示距离（view-distance，3–32 区块）</span>
            <input className="input" type="number" value={viewDistance} onChange={(e) => setViewDistance(e.target.value)} disabled={disabled} data-testid="server-config-view-distance" />
          </label>
        </div>
        <div className="form-row-2">
          <label className="field">
            <span className="field-label">模拟距离（simulation-distance，3–32 区块）</span>
            <input className="input" type="number" value={simulationDistance} onChange={(e) => setSimulationDistance(e.target.value)} disabled={disabled} data-testid="server-config-simulation-distance" />
          </label>
          <label className="field">
            <span className="field-label">出生点保护（spawn-protection，0–1000 格）</span>
            <input className="input" type="number" value={spawnProtection} onChange={(e) => setSpawnProtection(e.target.value)} disabled={disabled} data-testid="server-config-spawn-protection" />
          </label>
        </div>
        <div className="form-row-2">
          <label className="field">
            <span className="field-label">默认难度（difficulty）</span>
            <select className="select" value={difficulty} onChange={(e) => setDifficulty(e.target.value as typeof difficulty)} disabled={disabled} data-testid="server-config-difficulty">
              <option value="peaceful">和平（peaceful）</option>
              <option value="easy">简单（easy）</option>
              <option value="normal">普通（normal）</option>
              <option value="hard">困难（hard）</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">默认游戏模式（gamemode）</span>
            <select className="select" value={gamemode} onChange={(e) => setGamemode(e.target.value as typeof gamemode)} disabled={disabled} data-testid="server-config-gamemode">
              <option value="survival">生存（survival）</option>
              <option value="creative">创造（creative）</option>
              <option value="adventure">冒险（adventure）</option>
              <option value="spectator">旁观（spectator）</option>
            </select>
          </label>
        </div>

        <div className="form-section-title">开关选项</div>
        <label className="checkbox-line checkbox-big">
          <input type="checkbox" checked={onlineMode} onChange={(e) => setOnlineMode(e.target.checked)} disabled={disabled} data-testid="server-config-online-mode" />
          <span>
            <strong>开启正版验证（online-mode）</strong>：仅允许通过 Microsoft 正版验证的玩家加入；关闭后服务器进入离线模式（正版与离线客户端均可进入，请仅在私人/测试环境关闭）
          </span>
        </label>
        <div className="form-row-2">
          <label className="checkbox-line">
            <input type="checkbox" checked={pvp} onChange={(e) => setPvp(e.target.checked)} disabled={disabled} data-testid="server-config-pvp" />
            <span>允许玩家互相攻击（pvp）</span>
          </label>
          <label className="checkbox-line">
            <input type="checkbox" checked={whiteList} onChange={(e) => setWhiteList(e.target.checked)} disabled={disabled} data-testid="server-config-whitelist" />
            <span>启用白名单（white-list）</span>
          </label>
          <label className="checkbox-line">
            <input type="checkbox" checked={enforceWhitelist} onChange={(e) => setEnforceWhitelist(e.target.checked)} disabled={disabled} data-testid="server-config-enforce-whitelist" />
            <span>白名单踢出未授权玩家（enforce-whitelist）</span>
          </label>
          <label className="checkbox-line">
            <input type="checkbox" checked={allowFlight} onChange={(e) => setAllowFlight(e.target.checked)} disabled={disabled} data-testid="server-config-allow-flight" />
            <span>允许飞行（allow-flight，防止飞行被踢）</span>
          </label>
          <label className="checkbox-line">
            <input type="checkbox" checked={enableCommandBlock} onChange={(e) => setEnableCommandBlock(e.target.checked)} disabled={disabled} data-testid="server-config-command-block" />
            <span>启用命令方块（enable-command-block）</span>
          </label>
        </div>

        <div className="form-section-title">内存与启动命令（-Xms / -Xmx）</div>
        <div className="form-row-2">
          <label className="field">
            <span className="field-label">最小内存（MB，128–131072）</span>
            <input className="input" type="number" value={minMemory} onChange={(e) => setMinMemory(e.target.value)} disabled={disabled} data-testid="server-config-min-memory" />
          </label>
          <label className="field">
            <span className="field-label">最大内存（MB，256–262144）</span>
            <input className="input" type="number" value={maxMemory} onChange={(e) => setMaxMemory(e.target.value)} disabled={disabled} data-testid="server-config-max-memory" />
          </label>
        </div>
        <div className="field">
          <span className="field-label">保存后的启动命令预览（内存来自启动器保存的配置）</span>
          <code className="inline-command config-command-preview" data-testid="server-config-command-preview">{commandPreview}</code>
          <span className="field-hint">
            服务端由启动器启动时会使用上述 -Xms/-Xmx；Forge/NeoForge 的 user_jvm_args.txt 若自行设置了 -Xmx 可能覆盖此处的值（可在该文件中留空或调整）。
          </span>
        </div>
      </div>
    </Modal>
  );
}
