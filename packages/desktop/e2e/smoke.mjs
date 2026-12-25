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
const tempRoot = reuseDataDir ?? (await fsp.mkdtemp(path.join(os.tmpdir(), 'lumen-e2e-')));
const dataDir = reuseDataDir ?? path.join(tempRoot, 'data');
const runName = reuseDataDir ? 'real' : 'smoke';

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

// 全新冒烟：仅通过 LUMEN_USER_DATA_DIR 指定应用配置目录（初始数据目录 = <userData>/data），以便测试“更改数据目录”；
// 真实数据巡检：用 LUMEN_DATA_DIR 直接复用现有数据目录。
const childEnv = { ...process.env };
if (reuseDataDir) {
  delete childEnv.LUMEN_USER_DATA_DIR;
  childEnv.LUMEN_DATA_DIR = reuseDataDir;
} else {
  delete childEnv.LUMEN_DATA_DIR;
  childEnv.LUMEN_USER_DATA_DIR = tempRoot;
}

log(`数据目录：${dataDir}`);
const app = await electron.launch({
  executablePath: electronPath,
  args: [path.join(desktopRoot, 'out', 'main.cjs')],
  env: childEnv,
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
    const toggle = await window.$('[data-testid="override-toggle-mod-0"]');
    if (toggle) {
      await toggle.click();
      await window.waitForSelector('[data-testid="override-panel-mod-0"] .version-option', { timeout: 20000 }).catch(() => undefined);
      await window.waitForTimeout(300);
      await shot(window, 'manual-override');
      await toggle.click();
    }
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
    await window.waitForTimeout(700);
    await shot(window, 'settings');
    await window.evaluate(() => {
      const el = document.querySelector('[data-testid="account-card"]');
      el?.scrollIntoView({ block: 'start' });
    });
    await window.waitForTimeout(300);
    await shot(window, 'account');
    // 浅色主题 + 星蓝强调色巡检（不落盘：通过界面点击后用设置还原）
    await window.evaluate(() => window.scrollTo(0, 0));
    await window.evaluate(() => {
      const el = document.querySelector('[data-testid="appearance-card"]');
      el?.scrollIntoView({ block: 'start' });
    });
    await window.click('[data-testid="theme-light"]');
    await window.click('[data-testid="accent-blue"]');
    await window.waitForFunction(() => document.documentElement.dataset.theme === 'light' && document.documentElement.dataset.accent === 'blue');
    await window.waitForTimeout(300);
    await shot(window, 'settings-light-blue');
    await window.click('[data-testid="nav-profiles"]');
    await window.waitForSelector('[data-testid="profile-detail-name"]');
    await window.waitForTimeout(300);
    await shot(window, 'profile-light-blue');
    await window.click('[data-testid="nav-settings"]');
    await window.waitForSelector('[data-testid="appearance-card"]');
    await window.click('[data-testid="theme-dark"]');
    await window.click('[data-testid="accent-emerald"]');
    await window.waitForFunction(() => document.documentElement.dataset.theme === 'dark' && document.documentElement.dataset.accent === 'emerald');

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

    // 3.1 从资源库导入模组：打开资源库选择弹窗（空库时给出提示并可复用已有对象）
    await window.click('[data-testid="import-library-mod-btn"]');
    await window.waitForSelector('[data-testid="library-picker-search"]');
    await window.waitForFunction(
      () => document.querySelector('.modal')?.textContent?.includes('Not yet in the Library'),
      { timeout: 15000 },
    ).catch(async () => {
      const pickerText = await window.textContent('.modal');
      throw new Error(`资源库选择弹窗未显示空库提示：${pickerText}`);
    });
    await shot(window, 'library-picker-empty');
    await window.click('.modal-footer .btn');

    // 4. 设置：默认下载源、外观主题、账号卡片（未配置 Client ID 的可读错误）
    await window.click('[data-testid="nav-settings"]');
    await window.waitForSelector('[data-testid="mirror-card"]');
    await window.waitForTimeout(900);
    await shot(window, 'settings');
    const officialChecked = await window.isChecked('[data-testid="mirror-official"]');
    if (!officialChecked) throw new Error('默认下载源应为 Mojang 官方源');

    // 4.1 修改颜色主题：浅色 + 星蓝，实时生效并写入 config.json
    await window.click('[data-testid="theme-light"]');
    await window.click('[data-testid="accent-blue"]');
    await window.waitForFunction(() => document.documentElement.dataset.theme === 'light' && document.documentElement.dataset.accent === 'blue');
    await window.waitForTimeout(400);
    await shot(window, 'settings-light-blue');
    let cfgRaw = JSON.parse(await fsp.readFile(path.join(dataDir, 'config.json'), 'utf8'));
    if (cfgRaw.appearance?.theme !== 'light' || cfgRaw.appearance?.accent !== 'blue') throw new Error('主题设置未写入 config.json');
    log('主题切换：浅色 + 星蓝已生效并持久化');
    await window.click('[data-testid="nav-profiles"]');
    await window.waitForSelector('[data-testid="profile-detail-name"]');
    await window.waitForTimeout(300);
    await shot(window, 'profile-light-blue');
    await window.click('[data-testid="nav-settings"]');
    await window.waitForSelector('[data-testid="appearance-card"]');
    await window.click('[data-testid="theme-dark"]');
    await window.click('[data-testid="accent-emerald"]');
    await window.waitForFunction(() => document.documentElement.dataset.theme === 'dark' && document.documentElement.dataset.accent === 'emerald');

    // 4.1.1 界面语言：默认英文；切换中文立即生效并写入 config.json；切回英文
    const navEn = await window.textContent('[data-testid="nav-profiles"]');
    if (!navEn?.includes('Game Profiles')) throw new Error(`默认界面语言应为英文，实际导航文本：${navEn}`);
    await window.click('[data-testid="language-zh"]');
    await window.waitForFunction(() => document.querySelector('[data-testid="nav-profiles"]')?.textContent?.includes('游戏配置'), { timeout: 10000 });
    cfgRaw = JSON.parse(await fsp.readFile(path.join(dataDir, 'config.json'), 'utf8'));
    if (cfgRaw.language !== 'zh') throw new Error('切换中文后 config.json 中 language 应为 zh');
    await window.waitForTimeout(300);
    await shot(window, 'settings-zh');
    await window.click('[data-testid="language-en"]');
    await window.waitForFunction(() => document.querySelector('[data-testid="nav-profiles"]')?.textContent?.includes('Game Profiles'), { timeout: 10000 });
    cfgRaw = JSON.parse(await fsp.readFile(path.join(dataDir, 'config.json'), 'utf8'));
    if (cfgRaw.language !== 'en') throw new Error('切回英文后 config.json 中 language 应为 en');
    log('界面语言：默认英文、切换中文立即生效并写入 config.json、切回英文');

    // 4.2 账号：Microsoft 正版（未配置 Client ID 时给出可读错误）
    await window.click('[data-testid="account-mode-microsoft"]');
    await window.waitForSelector('[data-testid="ms-client-id-input"]');
    await window.click('[data-testid="ms-login-btn"]');
    await window.waitForFunction(() => Array.from(document.querySelectorAll('.toast-error .toast-message')).some((el) => (el.textContent ?? '').includes('Microsoft application Client ID is not configured')), { timeout: 15000 });
    await window.waitForSelector('[data-testid="account-card"]');
    await shot(window, 'account-microsoft');
    log('正版账号：未配置 Client ID 时提示了可读错误');
    await window.click('[data-testid="account-mode-offline"]');
    await window.waitForSelector('[data-testid="account-username"]');
    cfgRaw = JSON.parse(await fsp.readFile(path.join(dataDir, 'config.json'), 'utf8'));
    if (cfgRaw.account?.type !== 'offline') throw new Error('切回离线账号后 config.json 中 account.type 应为 offline');

    // 5. 实验性共享存储：开启需要两步确认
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
    await window.click('[data-testid="experimental-toggle"]');
    await window.waitForSelector('.modal .modal-footer .btn-primary');
    await window.click('.modal .modal-footer .btn-primary');
    await window.waitForFunction(() => !document.querySelector('[data-testid="experimental-badge"]'), { timeout: 10000 });
    await shot(window, 'experimental-disabled');
    cfgRaw = JSON.parse(await fsp.readFile(path.join(dataDir, 'config.json'), 'utf8'));
    if (cfgRaw.experimentalSharedStorage !== false) throw new Error('关闭后 config.json 中 experimentalSharedStorage 应为 false');
    log('实验性共享存储：两步确认开启、确认关闭，config.json 已恢复 false');

    // 6. 服务端页：新建弹窗加载版本列表
    await window.click('[data-testid="nav-servers"]');
    await window.waitForSelector('[data-testid="new-server-btn"]');
    await shot(window, 'servers-empty');
    if (!(await window.$('[data-testid="import-profile-server-btn"]'))) throw new Error('缺少“从配置导入服务端”按钮');
    await window.click('[data-testid="import-profile-server-btn"]');
    await window.waitForSelector('[data-testid="import-profile-select"]');
    await window.waitForSelector('[data-testid="import-profile-mod-0"]', { timeout: 20000 });
    await window.waitForSelector('[data-testid="keep-switch-0"]', { state: 'attached' });
    const summaryBefore = await window.textContent('[data-testid="import-profile-summary"]');
    const mod0Text = await window.textContent('[data-testid="import-profile-mod-0"]');
    if (mod0Text?.includes('未知')) throw new Error(`导入服务端对话框模组适用侧不应全为未知：${mod0Text}`);
    await window.click('[data-testid="import-profile-mod-0"] .yesno-switch');
    await window.waitForFunction((before) => {
      const el = document.querySelector('[data-testid="import-profile-summary"]');
      return el && el.textContent !== before;
    }, summaryBefore);
    await window.waitForTimeout(300);
    await shot(window, 'import-profile-server-dialog');
    await window.click('.modal-footer .btn:not(.btn-primary)');
    await window.click('[data-testid="new-server-btn"]');
    await window.waitForSelector('[data-testid="server-mc-select"]');
    await window.waitForFunction(() => {
      const sel = document.querySelector('[data-testid="server-mc-select"]');
      return sel && !sel.disabled && sel.options.length > 1;
    }, { timeout: 30000 });
    await window.waitForTimeout(1200);
    await shot(window, 'server-create-dialog');
    await window.click('.modal-footer .btn:not(.btn-primary)');

    // 7. 资源库页：空库 + 重建索引
    await window.click('[data-testid="nav-library"]');
    await window.waitForSelector('[data-testid="rebuild-index-btn"]');
    if (!(await window.$('[data-testid="library-import-btn"]'))) throw new Error('资源库页缺少“导入本地文件到资源库”按钮');
    const kindFilterHasWorld = await window.evaluate(() => {
      const sel = document.querySelector('[data-testid="library-kind-filter"]');
      return Boolean(sel && Array.from(sel.options).some((opt) => opt.value === 'world'));
    });
    if (!kindFilterHasWorld) throw new Error('资源库类型下拉框缺少“世界”选项');
    await window.click('[data-testid="rebuild-index-btn"]');
    await window.waitForTimeout(1200);
    await shot(window, 'library-empty');
    await window.selectOption('[data-testid="library-kind-filter"]', 'world');
    await window.waitForSelector('[data-testid="worlds-panel"]');
    await window.waitForSelector('[data-testid="worlds-scan-btn"]');
    await window.waitForSelector('[data-testid="world-backups-section"]');
    await window.waitForTimeout(300);
    await shot(window, 'library-worlds-tab');

    // 8. 更改资源库目录（迁移）与恢复默认 —— 原生文件夹选择框无法自动化，这里直接调用同一 IPC 验证逻辑
    const movedLib = path.join(tempRoot, 'library-moved');
    const libResult = await window.evaluate(async (dir) => {
      return await window.lumen.invoke('library.switchDir', { newDir: dir, migrate: true, jobId: 'e2e-libdir' });
    }, movedLib);
    if (!libResult.ok || libResult.result.config.libraryDir !== movedLib || !libResult.result.migrated) {
      throw new Error(`切换资源库目录失败：${JSON.stringify(libResult)}`);
    }
    log(`资源库目录已迁移到 ${movedLib}（${libResult.result.files} 个文件）`);
    const resetResult = await window.evaluate(async () => {
      return await window.lumen.invoke('library.switchDir', { newDir: null, migrate: true, jobId: 'e2e-libreset' });
    });
    if (!resetResult.ok || resetResult.result.config.libraryDir !== null) {
      throw new Error(`恢复默认资源库目录失败：${JSON.stringify(resetResult)}`);
    }

    // 8.1 语言持久化：切到中文后再切换数据目录并重新加载，重载后应仍为中文
    await window.click('[data-testid="nav-settings"]');
    await window.waitForSelector('[data-testid="language-zh"]');
    await window.click('[data-testid="language-zh"]');
    await window.waitForFunction(() => document.querySelector('[data-testid="nav-profiles"]')?.textContent?.includes('游戏配置'), { timeout: 10000 });

    // 9. 更改数据目录（迁移并重新加载）
    const movedData = path.join(tempRoot, 'data-moved');
    const switchResult = await window.evaluate(async (dir) => {
      return await window.lumen.invoke('app.switchDataDir', { newDir: dir, migrate: true, jobId: 'e2e-datadir' });
    }, movedData);
    if (!switchResult.ok) throw new Error(`切换数据目录失败：${JSON.stringify(switchResult)}`);
    if (switchResult.result.info.dataDir !== movedData || !switchResult.result.migrated) throw new Error('切换数据目录返回值不正确');
    const pointer = JSON.parse(await fsp.readFile(path.join(tempRoot, 'launcher-location.json'), 'utf8'));
    if (pointer.dataDir !== movedData) throw new Error('launcher-location.json 指针未更新');
    await fsp.access(path.join(movedData, 'config.json'));
    await fsp.access(path.join(movedData, 'profiles', 'ui-smoke.json'));
    log(`数据目录已迁移到 ${movedData}（${switchResult.result.files} 个文件），指针文件已更新`);
    await window.reload();
    await window.waitForSelector('.app-shell', { timeout: 30000 });
    await window.waitForSelector('[data-testid="profile-row-ui-smoke"]', { timeout: 15000 });
    await window.waitForFunction(() => document.querySelector('[data-testid="nav-profiles"]')?.textContent?.includes('游戏配置'), { timeout: 10000 }).catch(async () => {
      const navAfterReload = await window.textContent('[data-testid="nav-profiles"]');
      throw new Error(`重新加载后界面语言未保留为中文：${navAfterReload}`);
    });
    const newDataDirShown = await window.evaluate(async () => {
      const res = await window.lumen.invoke('app.info');
      return res.ok ? res.result.dataDir : null;
    });
    if (newDataDirShown !== movedData) throw new Error(`重新加载后应用仍使用旧数据目录：${newDataDirShown}`);
    await window.click('[data-testid="profile-row-ui-smoke"]');
    await window.waitForSelector('[data-testid="instance-dir-value"]');
    await shot(window, 'after-data-dir-switch');
    log('重新加载后使用新的数据目录，配置已迁移');
  }
} finally {
  await app.close().catch(() => undefined);
  if (!reuseDataDir) {
    if (process.env.LUMEN_E2E_KEEP) log(`保留测试数据目录：${tempRoot}`);
    else await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

if (pageErrors.length > 0) {
  console.error('[e2e] 页面未捕获异常：', pageErrors);
  process.exitCode = 1;
} else if (consoleErrors.length > 0) {
  console.warn('[e2e] 控制台错误（可能来自网络请求失败）：', consoleErrors);
}
log('E2E 完成');
