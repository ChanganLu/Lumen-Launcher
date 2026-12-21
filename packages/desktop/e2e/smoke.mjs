import { _electron as electron } from 'playwright-core';
import electronPath from 'electron';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(here, '..');
const artifactsDir = path.join(here, 'artifacts');
await fsp.mkdir(artifactsDir, { recursive: true });

const reuseDataDir = process.env.LUMEN_E2E_DATA_DIR ? path.resolve(process.env.LUMEN_E2E_DATA_DIR) : null;
const dataDir = reuseDataDir ?? (await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-e2e-')));
const runName = reuseDataDir ? 'real' : 'smoke';
const interactive = !reuseDataDir;

const pageErrors = [];
const consoleErrors = [];
let step = 0;

function log(message) {
  console.log(`[e2e] ${message}`);
}

async function shot(page, name) {
  step += 1;
  const file = path.join(artifactsDir, `${runName}-${String(step).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file });
  log(`截图：${file}`);
}

log(`数据目录：${dataDir}`);
const app = await electron.launch({
  executablePath: electronPath,
  args: [path.join(desktopRoot, 'out', 'main.cjs')],
  env: { ...process.env, LUMEN_DATA_DIR: dataDir },
});
let window;
try {
  window = await app.firstWindow();
  window.on('pageerror', (err) => pageErrors.push(String(err)));
  window.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  await window.setViewportSize({ width: 1360, height: 880 }).catch(() => undefined);
  await window.waitForSelector('.app-shell', { timeout: 30000 });
  await window.waitForSelector('.page', { timeout: 15000 });
  log('窗口已加载');

  if (reuseDataDir) {
    // ---------- 真实数据视觉巡检（只读为主） ----------
    await window.waitForSelector('[data-testid="profile-list"] .profile-row', { timeout: 10000 });
    await window.click('[data-testid="profile-list"] .profile-row');
    await window.waitForSelector('[data-testid="profile-detail-name"]');
    await window.waitForTimeout(400);
    await shot(window, 'profile-detail');
    // 展开 sodium 手动覆盖
    const toggle = await window.$('[data-testid="override-toggle-mod-0"]');
    if (toggle) {
      await toggle.click();
      await window.waitForSelector('[data-testid="override-panel-mod-0"] .version-option', { timeout: 20000 }).catch(() => undefined);
      await window.waitForTimeout(300);
      await shot(window, 'manual-override');
      await toggle.click();
    }
    // 滚动到锁文件摘要
    await window.evaluate(() => {
      const el = document.querySelector('[data-testid="lock-summary-card"]');
      el?.scrollIntoView({ block: 'start' });
    });
    await window.waitForTimeout(250);
    await shot(window, 'lock-summary');

    await window.click('[data-testid="nav-library"]');
    await window.waitForSelector('[data-testid="library-table"]', { timeout: 15000 });
    await window.waitForTimeout(400);
    await shot(window, 'library');

    await window.click('[data-testid="nav-settings"]');
    await window.waitForSelector('[data-testid="mirror-card"]');
    await window.waitForTimeout(600);
    await shot(window, 'settings');

    await window.click('[data-testid="nav-servers"]');
    await window.waitForSelector('.page');
    await window.waitForTimeout(300);
    await shot(window, 'servers');
  } else {
    // ---------- 全新数据目录的交互冒烟 ----------
    await window.waitForSelector('.empty-state, [data-testid="profile-list"] .profile-row');
    await shot(window, 'profiles-empty');

    // 1. 新建 Fabric 配置
    await window.click('[data-testid="new-profile-btn"]');
    await window.waitForSelector('[data-testid="create-profile-name"]');
    await window.waitForFunction(() => {
      const sel = document.querySelector('[data-testid="create-profile-mc"]');
      return sel && !sel.disabled && sel.value;
    }, { timeout: 30000 });
    await window.fill('[data-testid="create-profile-name"]', 'UI Smoke');
    await window.selectOption('[data-testid="create-profile-loader"]', 'fabric');
    await window.waitForFunction(() => {
      const sel = document.querySelector('[data-testid="create-profile-loader-version"]');
      return sel && !sel.disabled && sel.options.length > 1;
    }, { timeout: 30000 });
    await shot(window, 'create-dialog');
    await window.click('[data-testid="create-profile-submit"]');
    await window.waitForSelector('[data-testid="profile-detail-name"]', { timeout: 40000 });
    const detailName = await window.textContent('[data-testid="profile-detail-name"]');
    if (detailName?.trim() !== 'UI Smoke') throw new Error(`配置详情名称不正确：${detailName}`);
    await window.waitForSelector('[data-testid="lock-summary-card"]');
    const gameMc = await window.textContent('[data-testid="game-mc-version"]');
    log(`创建配置成功：MC ${gameMc?.trim()}`);
    await shot(window, 'profile-created');

    // 2. 添加模组：只指定项目名 sodium
    await window.click('[data-testid="add-mod-btn"]');
    await window.waitForSelector('[data-testid="direct-add-input-mod"]');
    await window.fill('[data-testid="direct-add-input-mod"]', 'sodium');
    await window.click('[data-testid="direct-add-submit-mod"]');
    await window.waitForSelector('[data-testid="resolved-mod-0"]', { timeout: 30000 });
    const resolved = await window.textContent('[data-testid="resolved-mod-0"]');
    log(`自动选中的 sodium 版本：${resolved?.trim()}`);
    await shot(window, 'mod-auto-selected');

    // 3. 展开手动覆盖并列出各版本
    await window.click('[data-testid="override-toggle-mod-0"]');
    await window.waitForSelector('[data-testid="override-panel-mod-0"] .version-option', { timeout: 30000 });
    await window.waitForTimeout(300);
    await shot(window, 'mod-override-panel');
    await window.click('[data-testid="override-toggle-mod-0"]');

    // 4. 设置：开启实验性共享存储需要两步确认
    await window.click('[data-testid="nav-settings"]');
    await window.waitForSelector('[data-testid="mirror-card"]');
    await window.waitForTimeout(900);
    await shot(window, 'settings');
    const officialChecked = await window.isChecked('[data-testid="mirror-official"]');
    if (!officialChecked) throw new Error('默认下载源应为 Mojang 官方源');
    await window.click('[data-testid="experimental-toggle"]');
    await window.waitForSelector('[data-testid="experimental-step1-next"]');
    await shot(window, 'experimental-warning-1');
    await window.click('[data-testid="experimental-step1-next"]');
    await window.waitForSelector('[data-testid="experimental-ack"]');
    const disabledBeforeAck = await window.isDisabled('[data-testid="experimental-confirm-enable"]');
    if (!disabledBeforeAck) throw new Error('未勾选确认前不应允许开启共享存储');
    await shot(window, 'experimental-warning-2');
    await window.click('[data-testid="experimental-ack"]');
    await window.click('[data-testid="experimental-confirm-enable"]');
    await window.waitForSelector('[data-testid="experimental-badge"]', { timeout: 10000 });
    await window.waitForSelector('[data-testid="experimental-warning"]');
    await shot(window, 'experimental-enabled');
    // 关闭（需要确认弹窗）
    await window.click('[data-testid="experimental-toggle"]');
    await window.waitForSelector('.modal .modal-footer .btn-primary');
    await window.click('.modal .modal-footer .btn-primary');
    await window.waitForFunction(() => !document.querySelector('[data-testid="experimental-badge"]'), { timeout: 10000 });
    await shot(window, 'experimental-disabled');
    const configRaw = JSON.parse(await fsp.readFile(path.join(dataDir, 'config.json'), 'utf8'));
    if (configRaw.experimentalSharedStorage !== false) throw new Error('关闭后 config.json 中 experimentalSharedStorage 应为 false');
    log('实验性共享存储：两步确认开启、确认关闭，config.json 已恢复 false');

    // 5. 服务端页：新建弹窗加载版本列表
    await window.click('[data-testid="nav-servers"]');
    await window.waitForSelector('[data-testid="new-server-btn"]');
    await shot(window, 'servers-empty');
    await window.click('[data-testid="new-server-btn"]');
    await window.waitForSelector('[data-testid="server-mc-select"]');
    await window.waitForFunction(() => {
      const sel = document.querySelector('[data-testid="server-mc-select"]');
      return sel && !sel.disabled && sel.options.length > 1;
    }, { timeout: 30000 });
    await window.waitForTimeout(1200);
    await shot(window, 'server-create-dialog');
    await window.click('.modal-footer .btn:not(.btn-primary)');

    // 6. 资源库页：空库 + 重建索引
    await window.click('[data-testid="nav-library"]');
    await window.waitForSelector('[data-testid="rebuild-index-btn"]');
    await window.click('[data-testid="rebuild-index-btn"]');
    await window.waitForTimeout(1200);
    await shot(window, 'library-empty');

    // 7. 回到配置页，确认列表与详情仍正常
    await window.click('[data-testid="nav-profiles"]');
    await window.waitForSelector('[data-testid="profile-row-ui-smoke"]');
    await window.waitForSelector('[data-testid="profile-detail-name"]');
    log('回到配置页正常');
  }
} finally {
  await app.close().catch(() => undefined);
  if (!reuseDataDir) {
    if (process.env.LUMEN_E2E_KEEP) log(`保留测试数据目录：${dataDir}`);
    else await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

if (pageErrors.length > 0) {
  console.error('[e2e] 页面未捕获异常：', pageErrors);
  process.exitCode = 1;
} else if (consoleErrors.length > 0) {
  console.warn('[e2e] 控制台错误（可能来自网络请求失败）：', consoleErrors);
}
log('E2E 完成');
