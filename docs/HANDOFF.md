# 项目：Minecraft 启动器（含资源库、自动下载与实验性共享存储）

> **交接状态（最新：2026-12-25，版本 v1.0.0，分支 master）**
> 新会话请先读下方“v1.0.0 交接”（中英文界面默认英文、游戏配置改名与 Windows 便携 EXE 打包），再按需阅读 v0.9.0 / v0.8.x / v0.7.x / v0.6.x / v0.5.0 / v0.4.0 历史交接与原始需求，以及 `docs/AGENTS.md`、`docs/MSA_LOGIN.md`、`docs/PITFALLS.md`、`CHANGELOG.md`。

## v1.0.0 交接（2026-12-25：中英文界面（默认英文）+ Windows 便携 EXE）

### 本轮完成内容

| 能力 | 说明 | 位置 |
| --- | --- | --- |
| 语言配置 | `LauncherConfig.language: 'en' \| 'zh'`，默认 **`en`**，保存于 `config.json`；`sanitizeConfig` 非法值回退英文；`ConfigPatch.language`；CLI `config set language en\|zh` | `core/src/config/config.ts`、`cli.ts` |
| 中英文切换 | 共享翻译器 `translateUiText(text, language)` + 约 1050 条 zh→en 词条表（精确 + 最长优先片段替换 + 全角标点归一化）；渲染层 `renderer/i18n.ts` 通过 `MutationObserver` 翻译文本节点与 `placeholder/title/aria-label/alt` 属性，中文模式恢复原文，可反复切换；`main.tsx` 启动启用英文，`App.tsx` 随 `config.language` 调用 `setUiLanguage`；主进程原生文件/目录对话框标题与筛选器按当前语言翻译 | `desktop/src/shared/i18nText.ts`、`i18n-en.json`、`renderer/i18n.ts`、`main.tsx`、`App.tsx`、`main/main.ts` |
| 设置页语言卡片 | `LanguageCard`：English / 简体中文按钮（`data-testid="language-en"` / `language-zh`），点击立即生效并写入 `config.json`，下次启动保留；toast 提示当前语言 | `renderer/pages/SettingsPage.tsx` |
| “配置”改名“游戏配置” | 导航项、页面标题、新建/删除确认、空状态等主要文案改为“游戏配置”（英文 **Game Profiles / Game Profile / New Game Profile**） | `App.tsx`、`ProfilesPage.tsx`、`ProfileDetail.tsx` |
| Windows 便携 EXE | `electron-builder` 26.18（devDependency；`pnpm-workspace.yaml` 允许 `electron-winstaller` 构建）；`packages/desktop/package.json` 的 `build`（appId `com.changanlu.lumen-launcher`、productName `Lumen Launcher`、输出 `dist-win`、`asar:false`、`files: out/**/* + package.json`、win portable x64、mac/linux 预留）；图标 `build/icon.ico`（16–256 多尺寸）与 `icon.png`；`scripts/dist.mjs` 先构建再用本机 Electron `dist` 目录（`--config.electronDist`）调用本地 electron-builder，默认 `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`；根脚本 `pnpm dist` / `pnpm dist:dir` | `desktop/package.json`、`scripts/dist.mjs`、`build/*`、根 `package.json`、`pnpm-workspace.yaml` |
| 版本号 | 0.9.0 → **1.0.0**（4 个 package.json、CLI、桌面端、默认 launcherVersion、User-Agent），进入首个 Release 版本；`.gitignore` 增加 `release/`、`dist-win/` | 根/包配置 |

### 本轮验证记录

- `pnpm typecheck`、`pnpm build` 通过；`pnpm test`：**17 个测试文件 / 165 个测试全部通过**（`profile.test.ts` 新增 `language` 默认 `en` / `zh` / 非法值 `'fr'→'en'` 断言）。
- **桌面端 E2E（全新临时目录，默认英文）通过**：默认导航 **Game Profiles**；设置页切到简体中文后导航立即变为 **游戏配置** 且 `config.json` 为 `language: "zh"`（截图 `smoke-10-settings-zh.png`）；切回英文恢复 **Game Profiles** 且 `language: "en"`；再次切到中文后执行数据目录迁移并 `window.reload()`，重载后导航仍为“游戏配置”（验证下次启动保留）；空库提示、Microsoft Client ID 错误等既有断言更新为英文并通过；既有主题/实验性存储/导入服务端弹窗/资源库世界页全部通过。目检截图 `smoke-02-create-dialog.png`、`smoke-07-settings.png`（英文）与 `smoke-10-settings-zh.png`（中文）显示正常。
- **打包与 EXE 启动验证**：`pnpm dist` 成功生成 `packages/desktop/dist-win/Lumen-Launcher-1.0.0-portable.exe`（约 106 MB）与 `dist-win/win-unpacked/Lumen Launcher.exe`；以 `LUMEN_USER_DATA_DIR` 指向临时目录启动便携 EXE，首次解压约 10–15 秒后出现 `Lumen Launcher` 窗口进程并创建 `data/config.json`（`"language": "en"`）；直接运行 `win-unpacked/Lumen Launcher.exe` 也正常初始化；测试后已结束相关进程。未签名（`no code signing certificate configured`）。

### 已知限制与下一步

- 界面英文通过 DOM 翻译实现，中文源文本仍保留在 JSX/TS 中作为词条键；核心/CLI 抛出的长 `LauncherError` 文案未收入词条表的部分在英文模式可能仍显示中文；个别动态拼接短句英文语序略生硬（如 “Added and parsedMod”），后续可按词条表补整句润色。
- **仅构建并验证了 Windows x64 便携 EXE（未签名）**；未生成 NSIS 安装程序/自动更新；未在 macOS/Linux 构建或运行桌面端（Linux amd64 虚拟机 `pnpm start` 未能启动窗口）；当前仅声称 **Windows 10 x64 实机验证**。`mac`/`linux` electron-builder 配置仅预留。
- 便携 EXE 首次启动解压约 10–15 秒；`dist-win/`（约 300 MB）已 gitignore，不随 Git 提交，已作为附件上传至 GitHub Release。**v1.0.0 已发布**：`main` 与标签 `v1.0.0` 已推送，Release 地址 <https://github.com/ChanganLu/Lumen-Launcher/releases/tag/v1.0.0>（附件 `Lumen-Launcher-1.0.0-portable.exe`，SHA-256 `6e0712a6c4d7556f4216a7bf4dccde3b5a2930d6a2e596eccb888122b56e4555`）。
- 本机旧的 `packages/desktop/release`、`packages/desktop/dist` 目录残留且可能被占用锁定，均已忽略；新构建统一输出 `packages/desktop/dist-win`。
- 后续可继续 Forge/NeoForge 客户端真实 GUI 启动验证、服务端控制台命令输入、英文词条润色、签名/安装包；发布新版本时先 `pnpm dist` 再用 `git tag` + GitHub Release 上传 EXE。

---

## v0.9.0 交接（2026-12-25：服务端常用配置编辑）

### 本轮完成内容

| 能力 | 说明 | 位置 |
| --- | --- | --- |
| 配置模型/校验/保存 | `server/serverConfig.ts`：`ServerPropertiesConfig`/`ServerJavaConfig`/`ServerConfigPatch`、`parseServerPropertiesConfig`、`applyServerPropertiesPatch`、`setServerProperty`、`effectiveServerJavaConfig`、`applyServerJavaPatch`、`normalizeManualSeed` 无关；校验失败 `SERVER_CONFIG_INVALID` 且不部分写入。`ServerManager.updateServerConfig(id, patch)` 写 `server.properties`（保留其它键）与 `server.json` 的 `java`；`ServerDetails` 新增 `properties`、`java`；`launchHint(details)` 默认用保存内存配置 | `core/src/server/serverConfig.ts`、`serverManager.ts` |
| 运行中保护与启动内存 | `LauncherContext.updateServerConfig` 运行中拒绝（`SERVER_RUNNING`）；`ServerRunner.start` 使用 `details.java` 的 `-Xms/-Xmx`（`--memory` 仅覆盖最大内存），启动日志显示内存；修复 CLI `accept-eula` 的 `launchHint` 覆盖保存内存问题 | `context.ts`、`serverRunner.ts`、`cli.ts` |
| 桌面端 UI | `ServerConfigDialog.tsx`：MOTD、端口（只读显示主世界目录）、最大人数、显示/模拟距离、出生点保护、难度、默认模式、正版验证/正版风险说明、PvP、白名单/强制白名单、允许飞行、命令方块、最小/最大内存与保存后启动命令预览；客户端范围校验；服务端运行中警告并禁用保存；`ServersPage` 新增“服务器配置…”按钮与配置摘要行、启动命令使用保存内存；IPC `servers.updateConfig` | `ServerConfigDialog.tsx`、`ServersPage.tsx`、`main.ts`、`styles.css` |
| CLI | `server config <id>` 查看配置与生效启动命令；`server config <id> --motd --port --online-mode --max-players --view-distance --simulation-distance --difficulty --gamemode --pvp --white-list --enforce-whitelist --allow-flight --enable-command-block --spawn-protection --min-memory --max-memory` 保存并回显 | `packages/cli/src/cli.ts` |
| 测试与文档 | `server.test.ts` 新增默认值/全量更新/属性文件保留其它键/server.json java/重新读取/launchHint/全部非法值+混合补丁不落盘测试；`server-process.test.ts` 新增保存内存 `-Xms/-Xmx` 与 `--memory` 覆盖测试；版本 **0.9.0**；`CHANGELOG.md` [0.9.0]；`docs/PITFALLS.md` #38；`docs/AGENTS.md`、`docs/HANDOFF.md`、`README.md`、`docs/APP_REVIEW.md`、`archive/README.md` 更新 | `packages/core/test/*`、`docs/*`、根配置 |

### 本轮验证记录

- `pnpm typecheck`、`pnpm build` 通过；`pnpm test`：**17 个测试文件 / 165 个测试全部通过**（原 163 + 新 2）；桌面端 `pnpm e2e` 通过。
- **真实 CLI 验证（`.dev-data`，验证后删除测试服务端）**：创建 Fabric 26.4.1 服务端 → `server config` 显示默认（端口 25565、正版验证开、最大人数 20、距离 10/10、内存 `-Xms512M -Xmx4096M`）→ 一次保存修改 motd/端口 25600/online-mode=false/最大人数 30/显示距离 12/模拟距离 8/难度 hard/模式 creative/pvp 关/白名单与强制白名单开/允许飞行开/命令方块开/出生点保护 0/内存 768–2560 → `server.properties` 对应键全部更新且保留 `level-type=minecraft\:normal`；`server.json` `java: {minMemoryMb:768,maxMemoryMb:2560}`；启动提示为 `java -Xms768M -Xmx2560M -jar fabric-server-launch.jar nogui`（`server accept-eula` 已同步）；`--online-mode maybe` 返回可读错误（需要 true 或 false）。验证后已 `server delete --yes` 清理。

### 已知限制与下一步

- 仅服务端停止时可保存配置；不热加载到运行中进程；界面未暴露 `level-name`、`level-seed`、`server-ip`、rcon、resource-pack 等较少用键（可手动编辑，启动器仅更新常用键、保留其它键）；Forge/NeoForge 的 `user_jvm_args.txt` 若写了 `-Xmx` 可能覆盖启动器保存值（已提示）；改端口不检查跨实例冲突（启动时探测并报 `SERVER_PORT_IN_USE`）。
- 下一步可增加更多 server.properties 字段与原始文本编辑器、配置修改后提示“需重启服务端”、端口冲突预检查；E2E 可创建测试服务端验证配置弹窗保存流程。**本轮未 push 到 GitHub**（仅本地提交）。

---

## v0.8.0 交接（2026-12-24：模组/资源包大版本匹配 + 任意版本强制手动覆盖）

### 本轮完成内容（均已通过类型检查、163 个测试、构建与 E2E）

| 能力 | 说明 | 位置 |
| --- | --- | --- |
| 大版本匹配 | `majorVersionFamily`（取前两段数字：26.4.1↔26.4、1.21.11→1.21、1.20.1→1.20）、`gameVersionMatch`（exact/major/none）、`versionProfileMatch`（game+loader）；`filterVersionsForProfile`/`selectVersionForProfile` 接受精确或同大版本族版本且**优先精确匹配**（无精确再回退同族）；加载器仍要求匹配；资源包不检查加载器 | `core/src/modrinth/select.ts` |
| API 查询放宽 | Modrinth 自动解析 `listVersions(project.id,{signal})` 不再传 game_versions/loaders 查询；CurseForge 自动解析与版本列表不再传 gameVersion 查询（否则 26.4 版本不会返回）；CurseForge `cfFileMatches` 改用大版本匹配、自动排序优先精确匹配；`listProjectVersions` 对两种来源返回全部版本并计算 `matchLevel`/`loaderMatch`/`matchesProfile` | `profile/resolver.ts`、`context.ts`、`modrinth/select.ts` |
| 任意版本强制手动覆盖 | pinned Modrinth / CurseForge 不再因 MC 或加载器不匹配报错（保留项目归属校验）；不匹配原因写入 `LockedModFile.forceReasons`（同大版本族不记入；资源包不检查加载器）；`GameLauncher` 与 `ServerRunner` 启动日志输出“手动强制覆盖的不匹配版本”警告（不阻止启动）；`ProjectVersionOption` 新增 `matchLevel`/`loaderMatch`；本地导入逻辑不变 | `profile/resolver.ts`、`profile/schema.ts`、`launch/launcher.ts`、`server/serverRunner.ts`、`context.ts` |
| 桌面端 UI | 手动覆盖版本单选框移除不匹配禁用（仅 busy 禁用），版本徽标：精确匹配 / 大版本兼容 / 游戏版本不匹配（仍可强制选择）/ 加载器不匹配（仍可强制选择）；提示文案说明大版本匹配与强制覆盖；模组/资源包与服务端模组列表显示“强制覆盖（不匹配）”徽标及原因；新增 `.version-option.mismatch-option` 样式 | `RequirementSection.tsx`、`ServersPage.tsx`、`styles.css` |
| 测试与文档 | `versions.test.ts` +2（大版本族/匹配级别/精确优先/资源包规则）；`integration.test.ts` 步骤 15（大版本模组自动匹配、列表匹配标记、手动固定不匹配模组/资源包并生成 `forceReasons`）；版本 **0.8.0**；`CHANGELOG.md` [0.8.0]；`docs/PITFALLS.md` #37；`docs/AGENTS.md`、`docs/HANDOFF.md`、`README.md`、`docs/APP_REVIEW.md`、`archive/README.md` 更新 | `packages/core/test/*`、`docs/*`、根配置 |

### 本轮验证记录

- `pnpm typecheck`、`pnpm build` 通过；`pnpm test`：**17 个测试文件 / 163 个测试全部通过**（原 160 + 新 3：versions +2、integration +1）；桌面端 `pnpm e2e` 通过（覆盖面板新版徽标、既有步骤无回归）。
- **真实 Modrinth 验证（`.dev-data`，验证后已移除测试条目，Profile 恢复仅 Sodium）**：
  - **GugleCarpetAddition（gca）**：`profile add-mod fabric-26-4-1 gca --source modrinth` 自动解析成功，选中 `v2.12.11+build.107`（声明支持 26.4，与 26.4.1 同大版本族）并自动解析必需依赖 `Carpet 26.4.1`；不再报“没有适用于 Minecraft 26.4.1 + fabric 的版本”。
  - **护眼大补丸（protect-my-eyes）**：自动添加仍按预期失败并提示 `NO_MATCHING_VERSION`（最新版本仅声明到 26.3，且提示可手动覆盖强制使用）；用 `--version-id XxXHXHXa --version-number 26.3.261129` 手动固定成功，锁文件记录 `forceReasons: ["所选版本未声明支持 Minecraft 26.4.1（声明支持：26.3、26.1.2、…）"]`，`profile launch --dry-run` 输出“手动强制覆盖的不匹配版本”警告。

### 已知限制与注意事项（v0.8.0）

- 大版本族按前两段数字划分：`26.4 ↔ 26.4.1` 兼容，同时 `1.21.11 ↔ 1.21.1` 也同属 `1.21` 族会被自动匹配；这是“大版本匹配”的取舍，实际不兼容由加载器/游戏启动时报错，启动前日志会给出强制覆盖警告（同族匹配不产生警告）。
- 加载器/游戏版本不匹配仅能通过手动覆盖选择；自动选择仍要求加载器匹配且为精确或同族。必需依赖继续按正常规则解析（支持大版本族），若强制版本依赖完全不可用的依赖，解析仍可能失败并给出可读错误。
- 强制覆盖原因仅基于 Modrinth/CurseForge 声明的元数据；远端资源包不校验 `pack_format`（仅按声明的游戏版本），游戏/资源包本身仍可能不兼容。
- 其余限制同 v0.7.x（备份为完整副本、服务端进程由启动器托管等）。**本轮未 push 到 GitHub**（仅本地提交）。

### 下一步建议

1. 为资源包加入基于 `pack.mcmeta`/`pack_format` 的远端兼容性提示（需下载后检查或解析 Modrinth 元数据）；对旧版本区分“同族补丁兼容”和“同大版本跨 minor”的策略可配置。
2. 服务端模组 UI 也支持展开版本列表/手动固定任意版本（目前服务端模组按项目名自动解析，强制覆盖可在核心/CLI pinned 流程使用）。
3. 依赖解析在用户强制版本不可用时给出更明确的“需要手动固定依赖”提示与一键选择。
4. 延续项：服务端控制台输入/真实 Forge/NeoForge GUI 启动验证、备份压缩/保留策略等。

---

## v0.7.1 交接（2026-12-24：调查 level.dat 无种子 + 手动输入世界种子）

### 本轮调查结论

- 用户提供的 `H:\Minecraft\Data\instances\fabric-26-4-1\saves\20261223\level.dat`（476 字节 gzip NBT → 解压 611 字节）是合法 NBT，但 `Data` 中**没有 `Seed` / `WorldGenSettings` 字段**（也没有任何包含 `seed` 的键），只有 `difficulty_settings`、`hardcore`、`spawn`、`Player` 相关、`DataPacks`、`LevelName=20261223`、`Version.Name=26.4.1` 等 → 不是解析器错误，而是该 `level.dat` 本身不含种子。未将用户文件/其中 `singleplayer_uuid` 写入仓库或文档；仅在本地只读检查。

### 本轮完成内容

| 能力 | 说明 | 位置 |
| --- | --- | --- |
| 手动种子（核心） | `WorldRecord.manualSeed?: string` 优先于自动 `seed`；`WorldView.seed` 返回生效种子 `manualSeed ?? 自动读取`；`scanWorlds` 保留手动种子；`normalizeManualSeed` 校验 64 位有符号整数（允许 +/-，拒绝空/文本/小数/越界，`WORLD_SEED_INVALID`）；`WorldStore.setManualSeed(id, seed|null)`（null 清除手动种子，恢复自动读取）；`context.setWorldManualSeed(worldId, seed|null)`；`createWorldBackup(worldId, {manualSeed?})` 备份前校验并保存手动种子，备份记录 `seed` 优先手动种子并设 `seedManual: true`；`WorldBackupRecord.seedManual?`；IPC `worlds.setSeed` | `core/src/library/worlds.ts`、`context.ts`、`main.ts` |
| 桌面端 UI | 世界表格种子列：显示生效种子 + 手动徽标 + “设置种子…”按钮（未知时“手动设置种子…”）；`SeedDialog` 弹窗（当前种子、`level.dat` 无种子说明、64 位整数输入、清除手动种子按钮）；备份弹窗：种子缺失时显示警告横幅与可选“手动输入世界种子”输入框（随备份请求提交 `manualSeed`），非法种子显示后端可读错误；备份表格种子列显示手动徽标 | `WorldsSection.tsx` |
| CLI | `world set-seed <ID> <种子>` / `world set-seed <ID> --clear`；`world backup <ID> [--force-running] [--seed <种子>]`；`world list` / `world backups` / 备份输出标注“（手动）” | `packages/cli/src/cli.ts` |
| 测试与文档 | `world-backup.test.ts` 新增 3 个用例（合法无种子 NBT → `seed:null`；`normalizeManualSeed` 有效/边界/非法；无种子世界手动设置→重扫保留→备份标注 `seedManual`→备份 `manualSeed` 选项→清除手动种子恢复未知）；版本 **0.7.1**；`CHANGELOG.md` [0.7.1]；`docs/PITFALLS.md` #36；`docs/AGENTS.md`、`docs/HANDOFF.md`、`README.md`、`docs/APP_REVIEW.md`、`archive/README.md` 更新 | `packages/core/test/world-backup.test.ts`、`docs/*`、根配置 |

### 本轮验证记录

- `pnpm typecheck`、`pnpm build` 通过；`pnpm test`：**17 个测试文件 / 160 个测试全部通过**（原 157 + 新 3）；桌面端 `pnpm e2e` 通过。
- **真实 CLI 验证（`.dev-data`，未触碰真实用户数据与用户世界文件）**：模拟无种子精简 `level.dat` 创建 `NoSeedWorld` → `world scan` 显示种子未知 → `world set-seed <id> -648181671033107903` → `world list` 显示 `-648181671033107903（手动）` → `world backup <id>` 备份记录种子（手动输入）→ `world backups` 显示（手动）→ `world set-seed <id> abc` 返回可读格式错误 → `world set-seed <id> --clear` 恢复未知。验证后清理测试世界、记录与备份。

### 已知限制与下一步

- 手动种子仅作为元数据用于列表显示与备份标注，不会修改世界文件或游戏内种子；只接受 64 位有符号整数，文本种子需先转换为数字种子。
- 已创建且种子为“未知”的旧备份不会自动更新，需为世界设置手动种子后重新备份（或删除旧备份）；暂未支持直接编辑已有备份的种子。
- 建议下一步：若需知道世界实际种子，可在游戏中用 `/seed` 或创建世界界面确认后手动填入；可考虑世界扫描时同时读取 `level.dat_old` 作为种子回退来源（需确认是否存在且含种子）。
- 其余限制同 v0.7.0。**本轮未 push 到 GitHub**（仅本地提交）。

---

## v0.7.0 交接（2026-12-24：世界并入资源库类型下拉框 + 世界备份）

### 本轮完成内容（均已通过类型检查、157 个测试、构建与 E2E）

| 能力 | 说明 | 位置 |
| --- | --- | --- |
| 世界并入类型下拉框 | 资源库页 `kindFilter` 新增 `world`（下拉项“世界”）；选中后主卡片内渲染 `WorldsPanel`，不再有底部独立世界卡片；搜索框复用过滤世界/备份；隐藏对象专属筛选项；世界记录表新增“种子”列与“来源运行中”徽标 | `LibraryPage.tsx`、`WorldsSection.tsx`、`styles.css` |
| 种子解析 | `library/worldNbt.ts`：`parseLevelDat`/`readLevelDatInfo`，支持 gzip/原始 NBT、`Data.Seed` 与 `Data.WorldGenSettings.seed`、BigInt 种子转字符串、`LevelName`/`Version.Name`，失败返回 `seed:null`；`scanWorlds` 持久化 `seed`；`WorldView` 新增 `seed`、`sourceRunning`（缺失 seed 时即时读取） | `core/src/library/worldNbt.ts`、`worlds.ts`、`context.ts` |
| 世界备份（资源库保存副本） | `WorldBackupStore`：`<libraryRoot>/world-backups/<id>/world/` + `world-backups/index.json`；`context.createWorldBackup(worldId,{allowRunning?})` 复制世界并记录种子、体积 `sizeBytes`、文件数 `files`、创建时间、来源、MC/加载器、`forcedWhileRunning`；来源运行中默认抛 `WORLD_SOURCE_RUNNING` 并说明风险，`allowRunning:true` 才强制备份；`listWorldBackups`、`deleteWorldBackup`（只删备份副本与记录）、`restoreWorldBackupToProfile`/`restoreWorldBackupToServer`（复用目标存在/`overwrite`/同位置/运行中拒绝与进度） | `worlds.ts`、`context.ts` |
| 桌面端 UI | 世界行新增“备份…”：弹窗显示来源、种子、目录与备份位置；来源运行中显示风险提示横幅 + 必勾选确认，按钮变“强制备份（来源运行中）”；完成后 toast 标注种子/体积/文件数；新增“资源库中的世界备份”表格（名称/ID/MC/加载器、来源+“运行中强制备份”徽标、种子、体积+文件数、创建时间、恢复到配置/服务端、删除备份二次确认）；导入/恢复弹窗支持世界记录与备份两种来源 | `WorldsSection.tsx`（导出 `WorldsPanel`）、`LibraryPage.tsx`、`main.ts`、`shared/api.ts`、`styles.css` |
| CLI | `world backup <ID> [--force-running]`（输出关联/种子/体积/文件数/位置与强制备份提示）、`world backups`、`world restore <备份ID> <profileId> [--name] [--overwrite]`、`world restore-server <备份ID> <serverId> [--overwrite]`、`world delete-backup <备份ID>`；`world scan/list` 显示种子与来源运行中 | `packages/cli/src/cli.ts` |
| 版本与文档 | 版本 **0.7.0**；`CHANGELOG.md` [0.7.0]；`docs/PITFALLS.md` #33–#35；`docs/AGENTS.md`、`docs/HANDOFF.md`、`README.md`、`docs/APP_REVIEW.md`、`archive/README.md` 更新 | 根配置、`docs/*`、`archive/README.md` |

### 本轮验证记录

- `pnpm typecheck`、`pnpm build` 通过；`pnpm test`：**17 个测试文件 / 157 个测试全部通过**（新增 `packages/core/test/world-backup.test.ts` 7 个：NBT 种子解析（Data.Seed 大整数、WorldGenSettings.seed 负数、LevelName/Version、损坏/缺失）、扫描记录种子、备份副本落盘与索引元数据、运行中默认拒绝与 `allowRunning` 强制标记、备份恢复配置/服务端与覆盖/运行中拒绝、删除备份不影响原始世界）。原 150 个测试通过。
- 桌面端 `pnpm e2e`（全新临时目录）通过：断言类型下拉包含 `world` 选项，选择后显示 `worlds-panel`、`worlds-scan-btn` 与 `world-backups-section`，截图 `smoke-19-library-worlds-tab.png`；其余既有步骤通过。
- **真实 CLI 验证（`.dev-data`，未触碰真实用户数据目录）**：生成带合法 NBT `level.dat`（Seed=9876543210123456）的测试世界 → `world scan` 显示种子且只记录路径；`world backup` 在 `.dev-data/library/world-backups/wb_20261224024101_3a72/world/` 创建真实副本并输出种子/体积/文件数/来源/位置；`world backups` 列出；`world restore <备份ID> forge-1-21-test --name RestoredBackupWorld` 成功恢复 level.dat + region；`world delete-backup` 删除副本与记录。验证后已清理测试世界、恢复副本、世界记录与 `world-backups` 目录。
- 运行中提示/强制备份由单元测试模拟 `gameLauncher.isRunning` / `serverRunner.isRunning` 验证；未在真实运行中的服务端上执行强制备份（风险行为）。

### 已知限制（v0.7.0）

- 备份为完整未压缩副本（占用≈世界目录大小）；无增量/差异备份、自动定时备份、数量上限或压缩；删除备份不可恢复（有二次确认）。
- 种子读取依赖 `level.dat` 的 `Data.Seed` 或 `Data.WorldGenSettings.seed`；模组/加载器未写入时显示“未知”。路径引用世界只读种子不统计体积；备份才有体积与文件数。
- `world-backups/` 属于资源库目录但不属于 CAS 对象索引：不计入资源库统计中的对象总数/占用空间/引用计数，也不受“重建索引”管理（不会被删除）；资源库目录迁移会一并复制。
- 来源是否运行中仅能感知当前启动器托管的进程（外部启动的游戏/服务端不会被识别）；强制备份不保证存档一致性。
- 其余限制沿用 v0.6.x（服务端由启动器托管、控制台只读、资源包不导入服务端、Forge/NeoForge 真实 GUI 启动待确认等）。**本轮未 push 到 GitHub**（仅本地提交）。

### 下一步建议

1. 备份压缩（zip 流式写入）与保留策略（最近 N 份/手动清理）、备份时校验 `level.dat` 读取；恢复前显示备份种子/体积二次确认。
2. 世界记录直接显示体积（可选按需统计按钮，不默认遍历大目录）；备份列表可按世界名分组/筛选。
3. 外部进程运行检测（端口/进程探测）以支持识别外部启动的游戏/服务端；备份/恢复的 E2E 完整流程（可注入测试世界与 NBT）。
4. 延续 v0.6.x：服务端控制台输入/强制停止按钮、Forge/NeoForge GUI 启动验证等。

---

## v0.6.1 交接（2026-12-24：修复导入服务端对话框适用侧全“未知” + 逐模组保留“是-否”滑块）

### 本轮完成内容

| 能力 | 说明 | 位置 |
| --- | --- | --- |
| 修复适用侧显示 | 对话框不再自行读取旧锁文件 side；后端 `resolveRequirementSide` 扩展为：`local.side → LockedModFile.side → 资源库索引元数据（local.sha1/locked.sha1）→ CAS 文件 `inspectImportMetadata` → Modrinth 项目 client_side/server_side（按项目缓存）→ unknown`；新增 `LauncherContext.getProfileModSides(profileId)` 与 IPC `profiles.modSides`。`importProfileToServer` 复用同一解析（缓存）保证过滤与显示一致 | `core/src/context.ts`、`main.ts`、`ImportProfileServerDialog.tsx` |
| 逐模组“是-否”滑块 | 每个模组行新增“保留：否 [滑块] 是”（默认仅客户端=否、其它=是）；用户可对任意模组切换保留/不保留，仅客户端切“是”显示“强制保留”徽标与警告；顶部摘要实时统计将保留/强制保留/仅客户端过滤/手动关闭/资源包；后端 `ImportProfileToServerInput` 新增 `keepMods`/`excludeMods`（匹配 project/projectId/`source:project`/`source:projectId`/title/local modId；keep 优先），结果新增 `excludedMods`；进度、toast 汇总与 CLI 输出同步；CLI `server import-profile ... [--exclude <项目名>]...` | `context.ts`、`ImportProfileServerDialog.tsx`、`ServersPage.tsx`、`styles.css`、`cli.ts`、`packages/core/src/context.ts` |
| 测试与文档 | 新增 `packages/core/test/profile-import-sides.test.ts`（2 个：资源库元数据/文件/Modrinth mock 项目解析 side；keepMods/excludeMods 逐模组选择与分类）；E2E 更新为等待解析完成、断言模组行不含“未知”、点击滑块后摘要变化；版本 **0.6.1**；`CHANGELOG.md` [0.6.1]；`docs/PITFALLS.md` #32；`docs/AGENTS.md`、`docs/HANDOFF.md`、`README.md`、`archive/README.md` 更新 | `packages/core/test/profile-import-sides.test.ts`、`packages/desktop/e2e/smoke.mjs`、`docs/*`、根配置 |

### 本轮验证记录

- `pnpm typecheck`、`pnpm build` 通过；`pnpm test`：**16 个测试文件 / 150 个测试全部通过**（原 148 + 新 2）。
- 桌面端 `pnpm e2e`（全新临时目录）通过：新建配置并添加 sodium 后，在服务端页打开“从配置导入服务端”，等待 `import-profile-mod-0` 与 `keep-switch-0`，断言模组行文本不再包含“未知”（sodium 正确显示为仅客户端），点击 `.yesno-switch` 后 `import-profile-summary` 文本发生变化并截图 `smoke-16-import-profile-server-dialog.png`；其余既有 E2E 步骤全部通过。
- 未触碰用户真实数据目录与真实账号配置。

### 说明与限制

- 适用侧未知仍可能出现在：本地/资源库 Forge/NeoForge 模组（`mods.toml` 无标准侧字段）、CurseForge 模组、旧锁文件且离线无法请求 Modrinth 项目的模组——按未知默认“是”（保留），可手动切为“否”。
- 打开对话框/切换配置时会按需请求 Modrinth 项目接口（每个缺失 side 的项目一次，进程内缓存仅限本次调用），网络慢时显示“正在解析模组适用侧…”加载态。
- 若 `keepMods` 与 `excludeMods` 同时包含同一模组，当前以 keep 优先；UI 不会同时发送两者。
- 其余限制同 v0.6.0（服务端进程由启动器托管、资源包不导入服务端且不支持强制保留、世界路径引用等）。**本轮未 push 到 GitHub**（仅本地提交）。

### 下一步建议

1. 对话框额外支持对资源包选择强制保留（当前明确提示服务端不加载资源包）；关注未知侧模组的手动提示是否足够。
2. 将 `resolveRequirementSide` 的 Modrinth side 结果缓存到 Profile 锁文件或资源库元数据（重新解析时写回），减少旧配置每次打开对话框的网络请求。
3. 延续 v0.6.0 建议：服务端控制台命令输入/强制停止按钮、世界大小预扫描/自动登记、Forge/NeoForge 真实 GUI 启动验证等。

---

## v0.6.0 交接（2026-12-24：服务端进程管理/自动端口、从配置导入服务端、资源库世界管理）

### 本轮完成内容（均已通过类型检查、148 个测试、构建与 E2E）

| 能力 | 说明 | 位置 |
| --- | --- | --- |
| 服务端进程启动/停止 | `ServerRunner`：`start`（EULA/端口/启动文件校验 → `JavaService.ensureJava` → 后台子进程 `nogui`）、实时日志（最近 300 行 + `<serverDir>/logs/lumen-server-*.log`）、识别 `Done` 为 `running`、就绪前退出/`FAILED TO BIND TO PORT` 记 `failed`；`stop` 默认写 stdin `stop\n` 等待退出（默认 20s，超时/force 强杀）；`status/listRunning/waitForExit/sendCommand/stopAll/killAll`。`context.startServer/stopServer/getServerProcessStatus/listRunningServers/waitForServerExit/sendServerCommand/stopAllServers/killServerProcesses`；运行中禁止删除服务端（`SERVER_RUNNING`）与切换数据目录（`DATA_DIR_BUSY`）；Electron `before-quit` 先尝试停止全部服务端（5s 后强制）再退出 | `core/src/server/serverRunner.ts`、`context.ts`、`main.ts` |
| 服务端桌面端 UI | 卡片新增“启动服务器（后台）”（需已同意 EULA）、“停止服务器…”（确认弹窗）、状态徽标（启动中/运行中/停止中/启动失败）、失败原因横幅、端口/level-name 显示、可折叠 `ServerConsole`（PID/端口/日志路径/自动滚动最近输出）；事件 `server-log`/`server-state`（App.tsx 维护 `serverRuntime`，刷新后 `servers.running` 恢复）；IPC `servers.start/stop/status/running/sendCommand` | `main.ts`、`shared/api.ts`、`App.tsx`、`ServersPage.tsx`、`styles.css` |
| CLI 服务端启动 | `lumen server start <id> [--memory MB]` 前台流式日志，Ctrl+C 发送 `stop` 优雅停止，失败退出码 1；`server list` 显示端口 | `cli.ts` |
| 端口分配与自动避让 | `server/ports.ts`：`parseServerPort`/`parseServerProperty`/`setServerPort`/`probePortAvailable`（0.0.0.0 绑定探测）/`allocateServerPort`（从 25565 起跳过已有实例端口与系统占用）。`ServerManager.create` 自动分配端口写入 `server.properties`；`ServerDetails` 新增 `port` 与 `levelName`；`ServerManagerOptions.isPortAvailable` 可注入。启动前再次探测，占用时抛 `SERVER_PORT_IN_USE`（含建议）。**回答用户：旧版本固定 25565 不会避让；现版本创建时自动避让，运行多个由启动器创建的实例默认 25565/25566/…** | `core/src/server/ports.ts`、`serverManager.ts` |
| 从游戏配置导入服务端 | `context.importProfileToServer({profileId, name?, forceKeep?})`：保留 MC 版本、加载器类型与版本创建服务端（自动端口）；遍历 `profile.mods` 判定 side（`local.side → 锁文件 side → CAS 本地文件元数据 → unknown`）；默认过滤仅客户端模组与全部资源包；`forceKeep`（project/projectId/`source:project`/title/local modId）强制保留仅客户端模组（本地条目写 `allowIncompatible` 与原因）；逐个 `addServerMod`，失败收集 `failedMods` 不中断；返回 `importedMods/forcedKeptMods/skippedClientMods/skippedResourcepacks/failedMods`。IPC `servers.importProfile`；桌面端“从配置导入服务端…”对话框（选择配置、名称、逐模组侧徽标与“强制保留”勾选、资源包提示、进度条、结果汇总）；CLI `server import-profile <profileId> [--name] [--force-keep]...` | `context.ts`、`main.ts`、`ImportProfileServerDialog.tsx`、`ServersPage.tsx`、`cli.ts` |
| 资源库世界管理（路径引用） | `library/worlds.ts`：`WorldStore`（`<libraryRoot>/worlds.json`，随库移动）、`WorldRecord/WorldView/WorldImportResult`、`worldRecordId`、`sanitizeWorldFolderName`、`worldDirHasLevelDat`。`context.scanWorlds()` 只扫描 Profile 实例 `saves/*` 与服务端 `<level-name>` 目录（要求 `level.dat`）并记录路径/来源/相对路径/元数据（不哈希不复制不统计大小）；`listWorlds` 动态解析当前路径与可用状态；`removeWorld` 只删记录；`importWorldToProfile(worldId, profileId, {targetName?, overwrite?})` 复制到 `saves/<name>`；`importWorldToServer(worldId, serverId, {overwrite?})` 复制到服务端 `<level-name>`；`copyDirectory` 递归复制并提供已复制字节进度；目标已存在默认拒绝 `WORLD_TARGET_EXISTS`、`overwrite` 才先删后复制；同位置 `WORLD_SAME_LOCATION`；来源不可用 `WORLD_SOURCE_MISSING`；来源配置/服务端运行中拒绝（`GAME_RUNNING`/`SERVER_RUNNING`）。IPC `worlds.scan/list/remove/importProfile/importServer`；桌面端 LibraryPage 新增 `WorldsSection` + `WorldImportDialog`（扫描、列表、路径、可用状态、导入到配置/服务端、覆盖勾选、进度、移除记录）；CLI `world scan/list/remove/import-profile/import-server` | `core/src/library/worlds.ts`、`context.ts`、`main.ts`、`shared/api.ts`、`WorldsSection.tsx`、`LibraryPage.tsx`、`cli.ts` |
| 版本与文档 | 版本 **0.6.0**（package.json ×4、CLI、桌面端、默认 launcherVersion、UA）；`CHANGELOG.md` 新增 [0.6.0]；`docs/PITFALLS.md` 新增 #28–#31；`docs/AGENTS.md`、`docs/HANDOFF.md`、`README.md`、`docs/APP_REVIEW.md`、`archive/README.md` 更新 | 根配置、`docs/*`、`archive/README.md` |

### 本轮验证记录

- `pnpm typecheck` 通过；`pnpm test`：**15 个测试文件 / 148 个测试全部通过**（新增 `server-process.test.ts` 7 个：端口解析/写入/分配、ServerRunner EULA/端口/重复启动/日志/就绪/优雅停止/失败退出、importProfileToServer 过滤与强制保留；新增 `worlds.test.ts` 3 个：扫描只写引用不复制、Profile→Profile 复制/冲突/改名/覆盖/同位置、Server↔Profile 复制/移除记录/来源缺失；`server.test.ts` 新增自动端口 25565/25566 及手动改端口避让测试）。原 137 个通过。
- `pnpm build` 通过；桌面端 `pnpm e2e`（全新临时数据目录）通过，新增“从配置导入服务端”对话框打开与截图（`smoke-16-import-profile-server-dialog.png`）、资源库世界管理区域存在检查。
- **真实验证（`--data-dir .dev-data`，未触碰真实用户数据目录）**：
  - 向 `fabric-26-4-1` 加入本地双端模组与仅客户端模组后执行 `server import-profile fabric-26-4-1 --name "Imported Fabric Server"`：真实运行 Fabric 安装器创建 26.4.1 服务端（自动分配端口 25565），保留 `Demo Both Sides`，过滤仅客户端 `sodium` 与 `Demo Client Only`。
  - `server accept-eula imported-fabric-server --yes` 后通过临时 vitest 冒烟（真实 `LauncherContext.startServer` + Java 25）启动：日志出现 `Starting Minecraft server on *:25565` 与 `Done (2.385s)! For help, type "help"`（状态 running，PID 有效）；`stopServer` 写入 `stop` 后优雅停止，退出码 0、状态 stopped（约 27s 含启动/停止）。
  - `world scan`：扫描到该服务端主世界 `world`，仅在 `library/worlds.json` 记录路径引用（新增 1）；`world import-profile <worldId> forge-1-21-test --name ImportedServerWorld` 由目标配置复制 26 个文件 / 2.1 MB；不带 `--overwrite` 再次导入报 `WORLD_TARGET_EXISTS` 与建议，带 `--overwrite` 成功；`world remove` 只移除记录（文件保留）。
  - 验证完成后已删除测试服务端、清理测试 Profile 内的本地测试模组、移除世界记录与复制出的测试世界目录（`.dev-data` 为 gitignored 开发数据）。
- **回答用户端口问题**：v0.5.0 及以前所有服务端 `server.properties` 固定 `server-port=25565`，不会自动避让；v0.6.0 起创建时自动从 25565 起选择空闲端口（避让已有实例配置端口与系统占用），启动前再检查端口，占用时给出可读错误（`SERVER_PORT_IN_USE`），可手动修改 `server.properties` 的 `server-port`（新实例创建时会尊重并避让手动修改的端口）。

### 已知限制与注意事项（v0.6.0）

- **进程托管范围**：服务端由启动器进程托管；关闭桌面端启动器时会先尝试优雅停止（最多 5s 后强制结束），不会作为独立守护进程/系统服务继续运行；CLI `server start` 为前台流式（Ctrl+C 优雅停止），不支持跨 CLI 进程的后台启动/停止；同一实例同时只允许一个运行进程。桌面端控制台只读（未做命令输入 UI，核心与 IPC 已有 `sendServerCommand`），未实现 RCON/自动重启。
- **从配置导入服务端**：资源包一律不导入且暂不支持强制保留（服务端不使用客户端资源包）；`forceKeep` 仅对仅客户端模组生效；远程模组的强制保留不会写入 `allowIncompatible` 标记（仅本地条目写入）；失败模组不回滚已创建的服务端，失败原因通过 `failedMods` 返回。CurseForge 模组没有侧信息（按未知保留）。
- **世界管理**：路径引用设计——扫描要求目录中存在 `level.dat`；只识别 Profile 的 `saves/*` 与服务端 `level-name` 主世界目录（不单独管理维度文件夹）；复制不预扫描大小（进度只有已复制字节数）；跨 MC 版本只复制不转换；复制到新位置后重新扫描会产生新的路径记录；`overwrite` 会永久删除目标世界文件夹；来源/目标游戏或服务端运行中时拒绝复制；删除记录不删文件。
- 其余沿用（Forge/NeoForge 真实 GUI 启动待确认、Paper/Purpur 插件管理未实现、CurseForge 真 key 未联调、macOS/Linux 无实机验证、打包安装程序未做）。**本轮未 push 到 GitHub**（仅本地提交）。

### 下一步建议（按优先级）

1. 服务端控制台交互输入命令（UI 加输入框调用 `servers.sendCommand`）、停止超时提示与强制停止按钮；可选后台守护/跨 CLI `stop`（pid 文件 + 控制文件或本地 IPC）。
2. 从配置导入服务端时支持选择是否保留资源包/更细的过滤预览、失败重试；以及在服务端页直接“导入世界…”快捷入口（目前世界导入在资源库页世界区域）。
3. 世界管理增强：扫描大小/显示世界信息（level.dat NBT 解析版本/种子/游戏模式）、重命名记录、导入后自动登记新记录、世界备份/快照（复制前保护）、展示所在维度列表。
4. 真实验证 Forge/NeoForge 客户端 GUI 启动；服务端模组远程添加的适用侧过滤；CurseForge 真 key；E2E 覆盖启动/停止服务端（可用 mock Java 脚本或临时最小服务端）与世界复制对话框完整流程。

---

## v0.5.0 交接（2026-12-24：模组适用侧标注 + 从资源库导入模组/资源包）

### 本轮完成内容（均已通过类型检查、测试、构建与 E2E）

| 能力 | 说明 | 位置 |
| --- | --- | --- |
| 模组适用侧类型与识别 | `ModSide = 'client' \| 'server' \| 'both' \| 'unknown'`；`normalizeModSide` / `modSideLabel` / `modSideFromFabricEnvironment` / `modSideFromModrinth`。Fabric `environment`（缺省 `*` → both）；Quilt `minecraft.environment`/`environment`（缺省 unknown）；旧 `mcmod.info` 的 `clientSideOnly`/`serverSideOnly`；Modrinth 项目 `client_side`/`server_side`（required/optional 视为支持）；**Forge/NeoForge mods.toml 无标准模组级侧字段 → unknown**。`ImportInspection.side` / `LocalFileInfo.side` / `LockedModFile.side` / `LocalFileInfo` 规范化；`ModrinthProject`/搜索 hit 增加 `client_side`/`server_side` 并映射为搜索命中 `side` | `profile/schema.ts`、`importer/inspect.ts`、`modrinth/client.ts`、`profile/resolver.ts`、`context.ts`（搜索命中） |
| 资源库元数据标注 | `LibraryObjectMeta` 新增 `side?`、`modId?`、`version?`、`format?`；`registerObject` 只覆盖已定义字段（保护已有 side 不被后续登记抹掉）；`addBuffer`/`putBufferWithHash`/`putFile`/`ensureObject` 透传元数据；`ExpectedFile`/`EnsureSpec`/`ensureBatch` 从锁文件带入 `side/version/(local) modId/format`。`inspectImportMetadata(bytes, filename, kind)` 只读元数据（`target=null` 时 `compatible=true, checkSkipped=true`），用于旧对象懒补全与 `library import`。`listLibraryFiles(kind)` 对缺 `side` 的模组对象读取字节补全（unknown 也持久化作为哨兵）；`pickLibraryFileName` 生成安全文件名 | `library/resourceLibrary.ts`、`library/installer.ts`、`importer/inspect.ts`、`context.ts` |
| 适用侧参与导入检查 | `ImportTarget.environment?: 'client' \| 'server'`（默认 client）；`checkModSide`：仅客户端模组 → 服务端，或仅服务端模组 → 客户端，追加不兼容原因（“模组适用侧不匹配…”），允许强制导入。Profile 本地/资源库检查使用 client；服务端本地/资源库检查使用 server | `importer/inspect.ts`、`context.ts`、`server/serverManager.ts` |
| 资源库导入（核心） | `context.importFileToLibrary(filePath)`（自动识别模组/资源包 → CAS + 元数据，不关联 Profile）；`listLibraryFiles(kind)`；`inspectLibraryImport(profileId, kind, hash)` / `importLibraryObject(profileId, kind, hash, {force})`；服务端 `inspectServerLibraryMod(id, hash)` / `importServerLibraryMod(id, hash, {force})`。类型校验（`LIBRARY_KIND_MISMATCH`/`LIBRARY_OBJECT_NOT_FOUND`/`LIBRARY_OBJECT_MISSING`）；对象仅以非 SHA1 哈希入库时自动补写 SHA1 对象；与本地文件导入共用 `source:'local'` 条目/强制导入/启动警告；锁文件记录 `local.side` 与 `LockedModFile.side` | `context.ts`、`server/serverManager.ts` |
| 桌面端 UI | 新增 `LibraryPickerDialog`（`library.files` 搜索/侧徽标/检查并导入）；配置页模组/资源包区块新增“从资源库导入…”按钮（原版禁模组、资源包可用），与本地导入复用 `LocalImportDialog`（强制导入需勾选）；服务端模组面板新增“从资源库导入模组…”按钮与侧徽标；资源库页新增“导入本地文件到资源库…”按钮、模组侧徽标与 `modId 版本` 信息；需求列表与服务端模组列表显示侧徽标；搜索命中显示 Modrinth 侧徽标。新增 IPC：`library.files`、`library.importFile`、`profiles.inspectLibraryImport`、`profiles.importLibraryObject`、`servers.inspectLibraryMod`、`servers.importLibraryMod`；`shared/api.ts` 导出 `ModSide`、`LibraryFileCandidate`；renderer `lib.ts` 增加 `MOD_SIDE_LABELS`/`modSideLabel`/`modSideTone` | `renderer/LibraryPickerDialog.tsx`、`RequirementSection.tsx`、`ServersPage.tsx`、`LibraryPage.tsx`、`LocalImportDialog.tsx`（沿用）、`main.ts`、`shared/api.ts`、`lib.ts` |
| CLI | `library import <本地文件>`、`library list [mod\|resourcepack] [--limit N]`（显示适用侧）、`profile import-library <id> <资源库哈希> [--kind mod\|resourcepack] [--force]`、`server import-library-mod <id> <资源库哈希> [--force]`（唯一哈希前缀解析 `resolveLibraryHash`）；`--help` 更新 | `packages/cli/src/cli.ts` |
| 版本与文档 | 版本 **0.5.0**（package.json ×4、CLI、桌面端、默认 launcherVersion、UA）；`CHANGELOG.md` 新增 [0.5.0]；`docs/PITFALLS.md` 新增 #25–#27；`docs/AGENTS.md`、`docs/HANDOFF.md`、`README.md`、`docs/APP_REVIEW.md`、`archive/README.md` 更新 | 根配置、`docs/*`、`archive/README.md` |

### 本轮验证记录

- `pnpm typecheck` 通过；`pnpm test`：**13 个测试文件 / 137 个测试全部通过**（新增 `packages/core/test/library-mods.test.ts` 9 个：Modrinth/Fabric 侧映射与标签、Fabric 模组检查记录 side 与元数据读取、适用侧不匹配作为不兼容原因、旧 mcmod.info 侧标记与 Forge 默认未知、`pickLibraryFileName`、资源库元数据保存/登记不覆盖已有字段、服务端从资源库导入（仅客户端需强制、双端直接导入、重复/哈希不存在/类型不符））。原 128 个测试全部通过。
- `pnpm build`（CLI + 桌面端）通过；桌面端 `pnpm e2e`（全新临时目录）通过，新增步骤：配置页点击“从资源库导入模组”打开空库选择弹窗（验证 `library.files` IPC 与提示）并截图 `smoke-06-library-picker-empty.png`；资源库页检查“导入本地文件到资源库…”按钮存在。
- **真实 CLI 验证（`--data-dir .dev-data`，不触碰真实用户数据目录）**：
  - `library list mod`：旧的远程模组 `Sodium` 首次列出时自动读取 `fabric.mod.json` 标注 **[仅客户端]** 并补全 `sodium 0.9.4+mc26.4`；`fabric-api` 为 **[客户端 + 服务端]**；旧本地 `demo-*.jar` 补全 side/modId/version。
  - `library import`：导入三个测试 Fabric 模组（`environment: client` / `server` / `*`）与 `pack_format=104` 测试资源包：输出分别标注 **仅客户端 / 仅服务端 / 客户端 + 服务端**，资源包识别为资源包；`library list mod` / `list resourcepack` 显示正确。
  - `profile import-library`（`fabric-26-4-1`，MC 26.4.1 + Fabric）：双端模组兼容导入，锁文件记录 `local.side = both`、`LockedModFile.side = both`；仅服务端模组默认拒绝（“模组适用侧不匹配：该模组仅适用于服务端，客户端无需安装”），`--force` 后导入成功（`side: server`）；资源包通过哈希前缀 + `--kind resourcepack` 导入成功；验证后测试条目已全部从该 Profile 移除（现仅 sodium）。
  - 真实创建 Fabric 26.4.1 服务端 `lib-test-server` → `server import-library-mod` 导入仅服务端模组成功并复制 `server-only.jar` 到 `mods/`；导入仅客户端模组被拒绝并输出适用侧原因；`server delete lib-test-server --yes` 删除成功（资源库对象保留）。
- `.dev-data` 中新增 `library/objects` 里的测试模组/资源包对象（`demo_client_only`、`demo_server_only`、`demo_both`、`demo-rp-ok.zip` 等）与相关元数据，均为 gitignored 开发数据；真实 `%APPDATA%` 目录未改动。

### 已知限制与注意事项（v0.5.0）

- **Forge/NeoForge 侧信息**：`mods.toml`/`neoforge.mods.toml` 没有标准模组级适用侧字段，本地导入/资源库中的 Forge/NeoForge 模组默认为 **未知**；只有 Modrinth 项目级 `client_side`/`server_side` 会写入远程解析的锁文件 side（本地 jar 不携带该信息）。不要用 `[[dependencies]]` 的 `side` 推断模组自身侧。
- **适用侧检查仅覆盖本地/资源库导入**：通过 Modrinth/CurseForge 项目名添加到服务端仍只按 MC 版本与加载器解析（不会因 Modrinth 标记仅客户端而阻止）；如需严格限制可在后续给 `resolveModRequirements`/服务端添加服务端侧解析检查。
- **从资源库导入生成 `source:'local'` 条目**：按 sha1 固定，不随上游更新；同一 modId 再导入需先移除；资源库选择器只按入库时间列出全部模组/资源包并支持搜索（无分页/侧筛选）；对象多时首次打开会对缺 side 的旧模组逐个读取文件（`unknown` 缓存后不再读）。
- **Forge/NeoForge 真实 GUI 启动**仍待确认（0.4.0 已做安装/解析/安装到实例/dry-run）；服务端进程控制、Paper/Purpur 插件管理仍未实现；CurseForge 真 key 未联调；macOS/Linux 无实机验证；打包安装程序未做。**本轮未 push 到 GitHub**（仅本地提交）。

### 下一步建议（按优先级）

1. 服务端添加 Modrinth 模组时也检查 `client_side === 'required' && server_side === 'unsupported'`（仅客户端模组）并给出可读错误/强制选项；客户端添加仅服务端模组时同理提示；在 `resolveModRequirements` 层统一支持 `environment`。
2. 资源库选择器增强：按适用侧/格式筛选、分页/懒加载、显示使用情况；资源库页支持按侧的筛选与批量导入（原生文件对话框）。
3. 本地/资源库导入支持“替换已有同 modId 条目”而不必先移除；资源库对象侧信息支持从 Modrinth 项目缓存补齐（对本地同哈希文件匹配）。
4. 服务端运行控制（启动/停止/控制台/内存参数与 `user_jvm_args.txt` 联动）、Paper/Purpur 插件管理。
5. E2E 覆盖资源库导入真实文件流程（可通过 IPC 直接调用 `library.importFile` 生成对象再在 UI 中选择，或 mock 原生对话框）；Forge/NeoForge 真实 GUI 启动验证；延续项（CurseForge 真 key、macOS/Linux、打包发布）。

---

## v0.4.0 交接（2026-12-23：Forge / NeoForge 客户端、服务端扩展、本地导入与强制导入）

### 本轮完成内容（均已通过类型检查、测试与构建）

| 能力 | 说明 | 位置 |
| --- | --- | --- |
| Forge 客户端加载器 | `ForgeService`：`maven.minecraftforge.net` 的 `maven-metadata.xml` + `promotions_slim.json`（推荐/latest，30 分钟缓存）；`listMcVersions/listVersions/defaultVersion/assertCompatible/installerInfo/fetchInstallerSha1`。`LoaderInstallerService.ensureForgeClient` 下载 `.sha1` 校验的安装器并 `--installClient`，读取合并生成的 `versions/<mc>-forge-<ver>/<mc>-forge-<ver>.json`（`ForgeBootstrap`、`--launchTarget forge_client`）。`resolveLibraries` 保留 URL 为空但有 sha1 的 `localArtifact`（`net.minecraftforge:forge:...:client`），解析器从安装目录校验并 `addBuffer` 入库 CAS | `core/src/loaders/{forge,installer}.ts`、`mojang/libraries.ts`、`profile/resolver.ts` |
| NeoForge 客户端加载器 | `NeoForgeService`：`maven.neoforged.net/releases` 元数据（官方不可达时回退 BMCLAPI），NeoForge→MC 映射（旧 `21.11.48→1.21.11`、`20.4.x→1.20.4`，新 `26.4.1.5-beta→26.4.1` 按已知 MC 集合消歧）、预发布识别与稳定优先排序。官方 Maven 不可达时 `createMirroredNeoForgeInstaller` 重打包安装器改写 `version.json`/`install_profile.json` 为 `https://bmclapi2.bangbang93.com/maven/`（含 `+`→`%2B`），`preseedMirroredLibraries` 用 `ResourceLibrary.ensureObject` 先下载依赖入库 CAS（429 限流退避 10–60s、最多 8 次）再复制到安装目录，安装器 `--installClient`（`net.neoforged.fml.startup.Client`）；`normalizeNeoForgeUrls` 还原锁文件 URL 为官方地址 | `core/src/loaders/{neoforge,installer}.ts`、`net/mirror.ts`（neoforged `/releases` 去掉后映射 `/maven`） |
| 加载器版本查询（UI/CLI） | `LauncherContext.listLoaderVersions(type, mc)` → `{versions, defaultVersion}`；IPC `loaders.versions`。新建配置对话框、配置详情“游戏与加载器”加载器下拉新增 Forge / NeoForge，并显示对应版本选择器/推荐标记；CLI `--loader forge|neoforge` 生效 | `context.ts`、`main.ts`、`ProfilesPage.tsx`、`ProfileDetail.tsx`、`cli.ts` |
| 启动校验 | `GameLauncher` 构造接收 `forge`/`neoforge`，启动前校验加载器版本与 MC 兼容（`LOADER_INCOMPATIBLE`）；合并版本 JSON、classpath、natives、dry-run 全链路支持 Forge/NeoForge | `launch/launcher.ts` |
| 本地模组/资源包导入（检查） | `versions.ts`：`parseVersionParts` / `compareVersionNumbers` / `satisfiesSemverRange` / `satisfiesMavenRange`；`importer/inspect.ts`：Fabric（`fabric.mod.json`，含 fabricloader 范围）、Quilt（识别并提示不支持）、Forge/NeoForge（`mods.toml` / `neoforge.mods.toml`，加载器家族推断、Maven 范围、旧 `mcmod.info`）、资源包（`pack.mcmeta` 的 `pack_format`/`supported_formats`/`min_format`/`max_format`）、无法识别=不兼容；`importer/packFormats.ts` + 内置 `data/pack-formats.json`（479 条）+ 缓存 `meta/pack_formats.json` + jsDelivr 刷新（`misode/mcmeta@summary/versions/data.min.json`） | `core/src/versions.ts`、`core/src/importer/*` |
| 本地导入（强制导入） | Profile schema `Requirement.local` / `ModSource 'local'` / `LockedModFile.local`；解析器 `resolveLocal`；`context.inspectImport(profileId, kind, filePath)` 与 `importLocalFile(profileId, kind, filePath, {force})`：不兼容且未 force 抛 `IMPORT_INCOMPATIBLE`（列出原因与强制导入建议），force 后 CAS 入库（`source:'local'`）、记录 `allowIncompatible` 与 `reasons`；启动日志对强制导入文件输出警告（不阻止启动）；本地条目不可手动覆盖。桌面端 `RequirementSection` 新增“从本地文件导入…”按钮 + `LocalImportDialog`（勾选后“强制导入”按钮才可用）+ 本地/强制导入徽标与原因；IPC `dialog.pickFile`、`profiles.inspectImport`、`profiles.importFile`；CLI `profile import <id> <file> [--kind mod|resourcepack] [--force]` | `profile/{schema,resolver}.ts`、`importer/*`、`context.ts`、`main.ts`、`localImportDialog`/`RequirementSection.tsx`、`cli.ts` |
| 服务端类型扩展 | `ServerType` 新增 `fabric`/`forge`/`neoforge`；`ServerManager.listVersions/listBuilds` 分流到 `FabricService.listGameVersions/listLoaders`、`ForgeService.listMcVersions/promotions`、`NeoForgeService.listMcVersions/versionsForMc`；`create` 调用 `LoaderInstallerService.installFabricServer/installForgeServer/installNeoForgeServer`（Fabric 用 fabric-installer CLI；Forge/NeoForge `--installServer`，NeoForge 镜像+预下载）。`ServerInstance formatVersion:2`（`launch: {kind:'jar'|'args',...}`、`loaderVersion`、`mods`、`lockedMods`；v1 读取兼容）；`launchHint` 按类型生成；仍生成 `server.properties` 与 `eula=false` 模板，EULA 只有显式 `confirmed:true` 才写 `eula=true` | `server/{providers,serverManager}.ts`、`loaders/{fabric,installer}.ts`、`context.ts` |
| 服务端删除 | `ServerManager.deleteServer(id, {confirmed:true})` 递归删除 `<data>/servers/<id>`（不触碰 `library/objects`）；未确认抛 `DELETE_CONFIRMATION_REQUIRED`；桌面端“删除服务端…”+ConfirmDialog；CLI `server delete <id> --yes`（提示将被删除的目录与 CAS 不受影响） | `server/serverManager.ts`、`context.ts`、`main.ts`、`ServersPage.tsx`、`cli.ts` |
| 服务端模组 | `addServerMod/removeServerMod/installServerMods/inspectServerMod/importServerMod`：仅 Fabric/Forge/NeoForge（其它 `SERVER_NO_MODS` 可读错误）；复用 `ProfileResolver.resolveModRequirements`；下载入库 CAS → 复制到 `<serverDir>/mods/`；移除时重解析依赖并只删除此前接管的过期文件（`path.basename` 校验，不删用户手动文件）；本地导入做检查与强制导入（`allowIncompatible`/`reasons`）。桌面端服务端卡片新增“服务端模组”面板（列表/依赖/移除/Modrinth/CurseForge 输入与通道/本地导入弹窗/进度条）；IPC `servers.{delete,addMod,removeMod,inspectMod,importMod,installMods}`；CLI `server mods|add-mod|import-mod|remove-mod` | `server/serverManager.ts`、`profile/resolver.ts`（公开 `resolveModRequirements`）、`context.ts`、`main.ts`、`ServersPage.tsx`、`cli.ts` |
| 版本与文档 | 版本号 **0.4.0**（package.json ×4、CLI `VERSION`、桌面 `APP_VERSION`、默认 launcherVersion、UA）；`CHANGELOG.md` 新增 [0.4.0]；`docs/PITFALLS.md` 新增 #19–#24；`docs/AGENTS.md` 更新；新增 `archive/README.md`（本轮无可归档的已跟踪临时文件，探测产物在 gitignored `.dev-data/probe`） | 根配置、`docs/*`、`archive/README.md` |

### 本轮验证记录

- `pnpm typecheck` 通过；`pnpm test`：**12 个测试文件 / 128 个测试全部通过**（新增 `packages/core/test/importers.test.ts` 18 个：semver/Maven 范围、NeoForge 版本映射、Fabric/Forge/NeoForge/Quilt/旧 `mcmod.info` 检查、资源包格式、内置格式表、ServerManager v1 兼容/删除确认与 CAS 保留/`SERVER_NO_MODS`/本地模组导入-拒绝-强制-移除清理-重复添加）。原有 110 个测试全部通过。
- `pnpm build`（CLI + 桌面端）通过；桌面端 `pnpm e2e`（全新临时数据目录，`LUMEN_USER_DATA_DIR`）通过并输出截图（配置创建、sodium 自动选版、手动覆盖、浅色+星蓝主题、账号错误、实验性共享存储、服务端弹窗、资源库/数据目录迁移）。
- **真实 CLI 验证（`--data-dir .dev-data`，未触碰用户真实 `%APPDATA%` 配置/账号/存档）**：
  - `server versions/builds`：fabric（26.4.1 共 50 个）、forge（79 个 MC 版本）、neoforge（23 个 MC 版本；`26.4.1` → `26.4.1.5-beta…`、`1.21.11` → `21.11.48` 稳定）均正常（NeoForge 元数据官方超时后自动切 BMCLAPI）。
  - Fabric 服务端：`server create --type fabric --mc 26.4.1` 真实运行 Fabric Installer 2.0.1 成功（Loader 0.20.1、`fabric-server-launch.jar`、Java 25）；`server add-mod fabric-26-server fabric-api` 成功（`fabric-api-0.170.1+26.4.1.jar` 进入 `mods/`）；`server import-mod` 兼容 Fabric 模组成功、不兼容模组默认拒绝、`--force` 强制导入（`[本地导入·强制]`）、`server remove-mod 3` 删除文件并保留其它模组；`server accept-eula --yes` 给出 `java -Xms512M -Xmx4096M -jar fabric-server-launch.jar nogui`；`server delete --yes` 删除目录且 `library stats` 显示资源库对象保留（`mod 4 个`）。
  - Forge 服务端：`server create --type forge --mc 1.21.11` 成功（61.2.6，生成 `libraries/net/minecraftforge/forge/1.21.11-61.2.6/{win,unix}_args.txt` 与 `forge-1.21.11-61.2.6-shim.jar`）；`server delete --yes` 成功。
  - NeoForge 服务端：`server create --type neoforge --mc 26.4.1` 在镜像改写 + 预下载 + 限流退避后成功（26.4.1.5-beta，生成 `libraries/net/neoforged/neoforge/26.4.1.5-beta/{win,unix}_args.txt`）；`accept-eula` 提示 `java -Xms512M -Xmx4096M @user_jvm_args.txt @libraries/net/neoforged/neoforge/26.4.1.5-beta/win_args.txt nogui`；`server delete --yes` 成功。
  - 客户端 Forge：`profile create --name "Forge 1.21 Test" --mc 1.21.11 --loader forge --loader-version 61.2.6` → 生效版本 `1.21.11-forge-61.2.6`、主类 `net.minecraftforge.bootstrap.ForgeBootstrap`、113 个 classpath 库；`profile install` 完成（4709 文件、132 个新下载、复用 4577）；`--dry-run` 使用 Java 21.0.13.1，命令含 `--launchTarget forge_client`。
  - 客户端 NeoForge：`profile create --name "Neo 26 Test" --mc 26.4.1 --loader neoforge --loader-version 26.4.1.5-beta` → 生效版本 `neoforge-26.4.1.5-beta`、主类 `net.neoforged.fml.startup.Client`、101 个 classpath 库；`profile install` 完成（5508 文件、13 个新下载、复用 5495）；`--dry-run` 使用 Java 25.0.1，命令含 `--fml.neoForgeVersion 26.4.1.5-beta --fml.mcVersion 26.4.1`。
  - 本地导入：Fabric Profile 导入 `demo-compat.jar`（`depends.minecraft >=26.4 <26.5`、`fabricloader >=0.16.0`）成功入锁；`demo-old.jar`（`>=1.20 <1.21`）默认拒绝；`--force` 后入锁且 dry-run 输出 `[Lumen] 警告：Demo Old（demo-old.jar）是强制导入的不兼容文件（…），如果游戏/加载器因此报错，请移除或更换该文件。`；验证后已从 `.dev-data` 的 `fabric-26-4-1` Profile 移除本地测试模组（现仅保留 sodium）。
- 本轮在 `.dev-data` 留下用于验证的 Profile（`forge-1-21-test`、`neo-26-test-2` 等）与 `loader-installs/`，均为 gitignored 开发数据；未写入真实用户数据目录、未改动用户已保存的 Client ID 与账号。

### 已知限制与注意事项（v0.4.0）

- **Forge / NeoForge 客户端尚未在本轮真实启动到主菜单**（已完成真实安装器安装、解析、`profile install` 与 `--dry-run` 命令核对；Fabric 26.4.1 曾在 v0.2.0 真实启动到主菜单）。如需确认 GUI 启动，请在桌面端/CLI 启动并查看 `<数据目录>/logs/launcher.log`（桌面）或 `logs/lumen-launch-*.log`。
- **NeoForge 安装依赖 BMCLAPI**：本机 `maven.neoforged.net` TCP 超时；BMCLAPI 限流（~10 req/分钟）且 302 目标镜像偶发不可用，预下载会退避重试（10–60s），首次安装可能耗时数分钟；已下载库进入 CAS，重试/其它安装可复用。`26.4.1` 目前只有 `26.4.1.x-beta`，默认选择最新 beta。
- **服务端范围**：仍不启动/管理服务端进程（只生成实例、模板、启动提示与模组文件）；服务端模组固定复制到 `mods/`（不使用共享存储硬链接）；Paper/Purpur 插件管理未实现；添加模组需 Modrinth 公开访问或 CurseForge key；服务端模组无 UI 通道搜索（通过项目 slug + 来源 + 通道添加；本地导入有检查弹窗）。
- **本地导入**：Quilt 仅识别提示不支持；同一 modId 的本地条目重复导入会被 `DUPLICATE_REQUIREMENT` 拦截（需先移除）；强制导入只记录警告，不阻止启动；无法识别的文件一律按不兼容处理。
- 其余延续：CurseForge 未用真实 key 联调；macOS/Linux 无实机验证；复制策略资源占用较大；打包安装程序未做。**本轮未 push 到 GitHub**（仅本地提交，除非用户另行指示）。

### 下一步建议（按优先级）

1. 用 Forge（如 1.21.11 + Forge 61.2.6）与 NeoForge（26.4.1 + 26.4.1.5-beta）在真实桌面端**启动到主菜单**，确认窗口/日志/模组加载正常；若需要，为 `profile launch --dry-run` 之前的未安装状态给出更明确的“请先安装/校验”提示（当前直接报 `LOADER_LIBRARY_MISSING`）。
2. 服务端运行管理：服务端进程启动/停止/控制台日志（JVM 内存与 `user_jvm_args.txt` 联动、EULA 显式确认后一键启动）、服务端模组搜索面板、Paper/Purpur 插件管理。
3. 桌面端对服务端模组添加/导入/删除的 E2E 自动化（Playwright 可隐藏/模拟原生文件对话框，或直接调用 IPC）；深/浅主题下新增界面（本地导入弹窗、服务端模组面板、删除确认）的截图巡检。
4. 本地导入体验细化：本地条目替换/重新导入、强制导入原因的 UI 换行、资源包格式表手动刷新入口。
5. 延续项：CurseForge 真 key 联调、macOS/Linux 实机、复制策略空间提示、打包发布。

---

## v0.3.3 发布准备：英文 README、审核说明与推送 GitHub

- `README.md` 重写为英文，突出 “personal, non-commercial, educational / personal learning project”，说明为何使用 Microsoft/Xbox Live/Minecraft Services API、数据与隐私处理、项目结构与限制；新增英文 `docs/APP_REVIEW.md` 供审核者查看（API 用途表、凭据处理、代码位置索引、测试覆盖、当前状态）。
- `docs/HANDOFF.md` 中具体的玩家名/UUID 已替换为占位符（公开仓库不记录个人游戏身份；登录后仍可用 CLI `--expected-name/--expected-uuid` 由用户现场传入校验）。
- 本地分支由 `master` 重命名为 `main`，远程 `origin = git@github.com:ChanganLu/Lumen-Launcher.git`（本机 SSH 密钥已认证为 ChanganLu），推送全部历史提交；仓库为 public、默认分支 main。
- 用户在填写 Mojang AppID 审批表单：Client ID = Azure 应用注册的 Application (client) ID；Directory (tenant) ID 在 Azure 门户 → 应用注册 → 该应用 → 概述（Overview）页的 “Directory (tenant) ID” 字段复制（GUID）。表单第 7 项填仓库 URL，第 8 项可参考 `docs/APP_REVIEW.md` 撰写。

## v0.3.1 排障更新：真实正版登录被 `login_with_xbox` 403 拒绝（根因：Client ID 白名单）

- **用户反馈**：用户在 Azure 注册了自己的 Client ID；Microsoft 页面提示“你现在已登录到 Lumen Launcher”，但启动器报登录失败；同一账号在 HMCL 可正常登录正版。
- **定位过程**：检查 `%APPDATA%\LumenLauncher\data`（`config.json` 已有用户填写的 `auth.msClientId`、`account.type=microsoft`、主题 light/blue，无 `accounts.json`）；Node fetch 直连 3 个下游端点可达；对照 HMCL `auth/microsoft/MicrosoftService.java` 与 `OAuth.java`，scope/RpsTicket/XSTS/identityToken 格式一致。为桌面端补上 `<数据目录>/logs/launcher.log` 文件日志与各阶段日志后，用用户已保存的 Client ID 运行 `lumen account login --expected-name <用户期望的玩家名> --expected-uuid <用户期望的 UUID>` 让用户完成一次设备码授权，得到真实日志：
  - 设备码获取/轮询成功（用户授权后拿到 Microsoft 令牌，scope=XboxLive.signin）
  - Xbox Live `user/authenticate` 成功；XSTS `xsts/authorize` 成功
  - `POST https://api.minecraftservices.com/authentication/login_with_xbox` → **HTTP 403** `{"errorMessage":"Invalid app registration, see https://aka.ms/AppRegInfo for more information"}`
- **根因**：Minecraft Services 对可调用其认证接口的 Entra 应用 Client ID 实行 **allowlist**，新注册的 Azure 应用默认不在名单内，与 Entra 配置（账户类型、公共客户端流、重定向 URI、API 权限）无关。HMCL 可用是因为它使用自己早已获批的 Client ID。官方指引为 <https://aka.ms/AppRegInfo>（= <https://help.minecraft.net/hc/en-us/articles/16254801392141>）：按页面提交应用审批表单（Microsoft Q&A 2026-08 获批案例给出的表单入口为 `https://forms.cloud.microsoft/Pages/ResponsePage.aspx?id=v4j5cvGGr0GRqy180BHbR-ajEQ1td1ROpz00KtS8Gd5UNVpPTkVLNFVROVQxNkdRMEtXVjNQQjdXVC4u`，提交后收到 Mojang Enforcement 邮件确认加入 allow list；审批不保证通过且需等待；另有案例被指到 Xbox Developer / ID@Xbox）。不要复用 HMCL 等其它启动器的 Client ID。
- **代码改动（v0.3.1）**：`MinecraftAuthChain.loginWithXbox` 识别 403 `Invalid app registration` → 抛 `MC_APP_NOT_ALLOWLISTED`，message 说明已通过微软登录/Xbox/XSTS，suggestion 引导 `aka.ms/AppRegInfo` 审批流程并可继续用离线账号；`MicrosoftAuthChain`/`MicrosoftOAuthClient` 支持注入 Logger；桌面端 `main.ts` 增加 `createDesktopLogger(dataDir)` 写入 `<数据目录>/logs/launcher.log`（≤2MB 轮转，不含令牌）；`auth.test.ts` 新增 403 白名单映射用例（现共 110 个测试）；`docs/MSA_LOGIN.md` 增加“HTTP 403 Invalid app registration（Client ID 白名单）”专节与错误表条目；`docs/PITFALLS.md` 第 18 条。
- **当前状态/下一步**：等待用户决定是否通过官方表单申请白名单（或提供已获批的 Client ID）；获批前真实正版登录在最后一步必然 403，离线账号与其余功能不受影响。获批后无需改代码：在 设置→账号 或 `lumen account login` 用同一 Client ID 重试即可；成功后可用 `--expected-name/--expected-uuid` 或桌面账号卡片核对玩家名/UUID 是否与用户期望值一致（具体值由用户提供，不写入仓库），再真实启动。用户数据目录中 `account.type` 仍为 `microsoft`（登录未成功故未保存账号），需要时可切回离线。
- **提醒**：不要把“403 Invalid app registration”再误判为网络/账号问题；也不再向用户建议复用其它启动器的 Client ID。桌面端日志已可用，后续排障请先看 `<数据目录>/logs/launcher.log`。

## v0.3.0 交接（本轮新增：正版账号登录、可修改文件/资源目录、颜色主题）

### 本轮完成内容（均已通过类型检查、109 个测试与 E2E）

| 能力 | 说明 | 位置 |
| --- | --- | --- |
| Microsoft 正版账号登录 | OAuth 2.0 **设备码流程**（`login.microsoftonline.com/consumers/oauth2/v2.0/{devicecode,token}`）→ Xbox Live `user/authenticate` → XSTS `xsts/authorize` → `authentication/login_with_xbox` → `entitlements/mcstore` → `minecraft/profile`；解析玩家名/UUID/XUID/皮肤；处理 pending/slow_down/expired/declined；XErr 错误码中文映射；refresh token 续期/轮换；多账号、活跃切换、移除；启动时令牌临近过期（30 分钟）自动刷新，凭据被撤销提示 `MSA_RELOGIN_REQUIRED` | `packages/core/src/auth/{accountStore,microsoft,minecraftAuth,authService,offline}.ts`、`net/http.ts`（新增 `requestRaw`） |
| Client ID 配置 | 第三方启动器必须自备 Azure 公共客户端应用（**不内置、不复用他人 Client ID**）：`config.auth.msClientId` 或环境变量 `LUMEN_MS_CLIENT_ID`；未配置/无效（AADSTS700016/700038）给出中文错误 + 注册指引；桌面端“设置 → 账号”含 Client ID 输入与折叠步骤；`docs/MSA_LOGIN.md` 为完整注册与排错指南 | `docs/MSA_LOGIN.md`、`SettingsPage.tsx` 的 `AccountCard` |
| 账号启动集成 | `config.account.type = offline | microsoft`；正版启动参数 `userType=msa`、真实 `--accessToken/--uuid/--xuid/--username`；**启动日志文件、界面日志与 CLI `--dry-run` 会把 `--accessToken` 等脱敏为 `***`**（`redactCommand`/`describeCommandForLog`）；`accounts.json` 只保存公开身份与 `plain:` 前缀密文令牌 | `launch/arguments.ts`、`launch/launcher.ts`、`context.ts` |
| 桌面账号 UI | 离线/Microsoft 两个页签；账号列表（玩家名、UUID、XUID、活跃/当前启动徽标、令牌到期）支持设为活跃/刷新凭据/移除；「使用 Microsoft 登录」弹出设备码对话框（大号设备码、复制、打开微软页面、自动轮询、取消/重试、错误展示）；登录成功自动切换为 Microsoft 模式并刷新账号列表 | `SettingsPage.tsx`、`main.ts` IPC `auth.*` |
| CLI 账号命令 | `account list|status|login [--client-id --expected-name --expected-uuid --no-switch]|use|refresh|remove`；`config set ms-client-id|account-type` | `packages/cli/src/cli.ts` |
| 修改数据目录 | 桌面端「设置 → 目录与下载 → 更改目录…」：选择新目录、可选迁移全部现有数据（`copyDirectory`）或仅切换空配置；写 `<Electron userData>/launcher-location.json` 指针并重建上下文、界面自动 reload；禁止选当前数据目录的上级/子目录；游戏运行中拒绝切换；`LUMEN_DATA_DIR` 环境变量仍最高优先（测试用 `LUMEN_USER_DATA_DIR` 隔离 userData） | `main.ts`（`app.switchDataDir`、`dialog.pickDirectory`）、`core/src/fsutil.ts` |
| 修改资源库目录 | `config.libraryDir`（默认 `<数据目录>/library`）；`LauncherContext.switchLibraryDir({newDir, migrate})` 迁移 library（对象/索引/计数）并切换根目录或恢复默认，旧目录不删除；桌面端弹窗 + 迁移进度；CLI `config set library-dir`（不自动迁移） | `context.ts`、`ResourceLibrary.setRoot`、`SettingsPage.tsx` |
| 修改每配置实例（游戏）目录 | `Profile.instanceDir`（默认 `<数据目录>/instances/<id>`）；配置页“游戏与加载器 → 实例目录”显示路径、支持更改/恢复默认；非结构性修改（锁文件保持有效），新目录在下次启动/校验时从资源库重新物化；CLI `profile update <id> --instance-dir <目录> | --reset-instance-dir` | `profile/schema.ts`、`installer.ts`（`layout(profile)`）、`ProfileDetail.tsx` |
| 颜色主题 | `config.appearance = { theme: dark|light|system, accent: emerald|blue|violet|amber|rose }`；桌面端「外观主题」卡片（三张主题预览 + 5 个强调色色板）点击立即生效并持久化；“跟随系统”监听 `prefers-color-scheme`；`styles.css` 全面 CSS 变量化（`color-mix` 派生透明度），浅色主题 + 强调色文字对比度修正；控制台/JSON 视图保持深色；CLI `config set theme|accent` | `App.tsx`（设置 `data-theme/data-accent`）、`styles.css`、`SettingsPage.tsx` 的 `AppearanceCard` |

### 本轮验证记录

- `pnpm typecheck` 通过；`pnpm test`：**11 个测试文件 / 109 个测试全部通过**。新增：
  - `packages/core/test/auth.test.ts`（本地 mock Microsoft/Xbox/Minecraft 服务，覆盖设备码请求与轮询、pending/slow_down/expired/declined、XSTS XErr 2148916238、未拥有游戏、期望账号校验、AbortSignal 取消、XBL/XSTS/identityToken 请求体与请求头、账号保存、令牌复用/自动刷新/轮换/撤销重登、离线模式、多账号切换/移除、损坏账号文件、命令行脱敏）。
  - `packages/core/test/fsutil.test.ts`（copyDirectory 递归/跳过/取消/自身与子目录保护/符号链接）。
  - `integration.test.ts` 新增步骤 12（自定义实例目录物化 14 个文件并恢复默认）、13（资源库目录拒绝子目录、迁移切换、切回默认）、14（正版设备码登录 → accounts.json → dry-run 启动参数含真实令牌/UUID/玩家名且日志无令牌）。
- **真实端点探测**：`LUMEN_MS_CLIENT_ID=<无效 GUID> lumen account login` 实际请求 `login.microsoftonline.com/consumers/oauth2/v2.0/devicecode`，确认 `AADSTS700016`（未注册的合法 GUID）与 `AADSTS700038`（格式无效）均映射为“Microsoft 应用 Client ID 无效或未启用公共客户端”并附 Azure 注册建议；旧 Xbox Live Client ID `00000000402b5328` 在该端点不可用。
- 桌面端 `pnpm e2e`（全新临时目录，LUMEN_USER_DATA_DIR 隔离）通过：新建配置/添加 sodium/手动覆盖；**主题切换浅色+星蓝**（验证 `data-theme/data-accent` 与 config.json，截图后还原）；**账号切到 Microsoft 模式未配置 Client ID 时提示可读错误**并截图；两步确认开关实验性共享存储；服务端弹窗；**资源库目录迁移/恢复默认（IPC）**；**数据目录迁移（14 个文件 + launcher-location.json 指针）→ 界面重新加载后新数据目录生效**。
- 真实数据巡检（`LUMEN_E2E_DATA_DIR=.dev-data`）新增深色/浅色两套主题截图（`packages/desktop/e2e/artifacts/real-*.png`）；`.dev-data` 中真实配置（MC 26.4.1 + Fabric + Sodium）仍可离线账号启动（dry-run 验证输出脱敏后的命令）。
- 版本号升至 **0.3.0**（4 个 package.json、CLI/桌面/默认 launcherVersion/UA）。

### 关于用户提供的账号信息（重要）

- 用户拥有一个正版 Minecraft 账号（期望的玩家名与 UUID 由用户提供，**不写入仓库**；测试使用中立的 `TestPlayer` / `11111111-2222-…`）。用户曾提供微软账号手机号作为账户说明——**手机号不需要也不应填入启动器**（登录只在微软官方页面输入），未写入任何代码、配置、测试或文档。CLI 支持 `lumen account login --expected-name <期望玩家名> --expected-uuid <期望 UUID>` 在登录后做校验（参数由用户在终端提供）。
- **真实登录的最后一步需要用户本人操作**：注册自己的 Azure 应用（免费，见 `docs/MSA_LOGIN.md`）→ 把 Application (client) ID 填入 `lumen config set ms-client-id <ID>` 或桌面“设置 → 账号” → 点击“使用 Microsoft 登录” / 运行 `lumen account login` → 在打开微软页面的浏览器里输入设备码并用该账户登录同意。启动器不会、也不应接触 Microsoft 密码/验证码。
- 已登录账号数据保存在 `<数据目录>/accounts.json`（当前为 `plain:` 前缀密文，请勿分享数据目录；后续可换成系统密钥库/DPAPI 的 `SecretCipher` 实现）。

### 下一步建议（按优先级，更新自 v0.2.0）

1. **完成真实正版登录验证**：用户提供 Azure Client ID 后，在桌面端/CLI 完成一次设备码授权，确认返回的玩家名/UUID 与用户期望值一致，并用该账号真实启动游戏到主菜单（代码路径已全部实现并用 mock 覆盖；启动参数 `--accessToken/--uuid/--xuid/--username` 已由集成测试验证）。
2. **令牌存储加固**：为桌面端提供基于 `safeStorage`（Windows DPAPI）的 `SecretCipher` 并处理与 CLI 的互操作（或对 accounts.json 做 DPAPI 封装 + CLI 通过 PowerShell 解密），或提示用户设置文件权限。
3. Forge / NeoForge 客户端安装与启动；Fabric/Forge 服务端；服务端运行控制。
4. 桌面端“选择文件夹”原生对话框的人工/自动化（可用 Electron dialog mock 或 `--e2e` 注入路径）与目录迁移的磁盘空间检查、迁移后续清理选项。
5. 主题细化：更多配色/自定义强调色、浅色主题下所有页面的细节打磨（目前已截图巡检设置与配置页，可继续检查服务端/资源库/弹窗/日志区域）。
6. 其余同 v0.2.0：CurseForge 真 key 联调、macOS/Linux 实机验证、实例导出/导入、打包发布等。

### v0.2.0 已知限制中本轮已解决/仍保留

- 已解决：正版 Microsoft 登录（实现完成；真实账号授权需用户 Client ID，见上）；可修改数据目录/资源库目录/实例目录；颜色主题。
- 仍保留：Forge/NeoForge 与 Fabric/Forge 服务端、CurseForge 真 key 联调、macOS/Linux 实机验证、桌面端打包安装程序、复制策略约 600MB/配置、离线账号在线功能不可用。

---

> **以下为上一轮交接（2026-12-21，版本 v0.2.0），保留作历史参考。**
> 本轮（v0.2.0）完成了内核 + CLI + Electron 桌面端 + 真实游戏启动验证。

## v0.2.0 交接（历史）

### 当前进度（已完成并验证）

| 模块 | 状态 | 位置 |
| --- | --- | --- |
| 资源库（CAS `library/objects/<xx>/<hash>`、索引、引用计数仅展示、重建索引不删文件） | ✅ | `packages/core/src/library/{resourceLibrary,usage,installer}.ts` |
| 下载器（SHA1/256/512/MD5 校验、临时文件+原子重命名、重试、官方↔BMCLAPI 回退、进度回调） | ✅ | `packages/core/src/net/{downloader,http,mirror}.ts` |
| Mojang 元数据（版本清单/版本 JSON/资产索引/SHA1 校验/缓存/离线回退/Java 运行时清单） | ✅ | `packages/core/src/mojang/*` |
| 加载器（原版 + Fabric；Fabric Meta 列表/profile/兼容性校验/Maven 校验侧车补全哈希） | ✅（Forge/NeoForge 仅可读错误） | `packages/core/src/loaders/fabric.ts` |
| 模组/资源包来源（Modrinth 搜索/版本/依赖/通道；CurseForge 客户端需 `x-api-key`） | ✅（CF 未用真实 key 联调） | `packages/core/src/{modrinth,curseforge}/*` |
| Profile 锁文件（用户声明 auto/pinned/channel + 解析结果；漂移检测；人类可读 JSON） | ✅ | `packages/core/src/profile/*` |
| 安装器（期望清单、分阶段进度、物化、过期模组清理、stat 缓存校验、自动修复） | ✅ | `packages/core/src/library/{installer,materialize}.ts` |
| 实验性共享存储（开关默认 false、两步确认文案、硬链接/符号链接及回退、复制↔共享切换按 inode 识别） | ✅ | `packages/core/src/library/materialize.ts` + 桌面设置页 |
| 启动（classpath/JVM/游戏参数、natives 子目录与旧版解压、Java 选择与自动下载、日志与进程生命周期） | ✅（真实启动 26.4.1 Fabric 到主菜单） | `packages/core/src/launch/*` |
| Java 运行时下载（`lumen java provision`；真实下载 Java 21 delta 验证） | ✅ | `packages/core/src/mojang/javaRuntime.ts` |
| 服务端（Paper Fill v3 / Purpur / Vanilla；独立目录；`server.properties` + `eula=false` 模板；显式确认才写 `eula=true`） | ✅（未做服务端进程启动与管理） | `packages/core/src/server/*` |
| CLI（`lumen`，覆盖 versions/config/profile/library/java/server/info） | ✅ | `packages/cli/src/cli.ts` |
| 桌面端 Electron（配置 / 服务端 / 资源库 / 设置四页；真实数据视觉巡检通过） | ✅ | `packages/desktop/src/*` |
| 测试 | ✅ 83 个（`pnpm test`）；`pnpm typecheck` 通过；桌面 `pnpm e2e` 通过 | `packages/core/test/*`、`packages/desktop/e2e/smoke.mjs` |
| 文档（AGENTS/CHANGELOG/PITFALLS/README） | ✅ | `docs/*`、根目录 |

### 已验证的关键事实（本轮实测）

- 环境：Windows 10、Node v24.20.0、pnpm 12.3.4、Electron 45.8.2（npmmirror 镜像）、本机 PATH 有 Java 25.0.1（HMCL 的 Mojang `java-runtime-epsilon`）。
- 外部 API 现状（2026-12）：Minecraft 最新正式版 **26.4.1**（`javaVersion: java-runtime-epsilon / 25`），`assetIndex 36`（5404 个对象、约 463 MB）；Fabric 支持 26.4.1（加载器 0.20.1，intermediary 0.0.0）；**PaperMC API v2 已 sunset（410），必须用 Fill v3** `https://fill.papermc.io/v3`；Modrinth/CurseForge/Purpur/Forge promotions 可达。
- **最小示例（真实运行）**：`.dev-data` 中创建 `fabric-26-4-1`（MC 26.4.1 + Fabric 0.20.1 自动最新稳定版），只指定模组名 `sodium` → 自动选中 `mc26.4-0.9.4-fabric` [release]（并自动解析 `fabric-api` 依赖）；`profile install` 下载 5489 个文件（复用 1），物化 5490 个文件（资源库 612 MB，实例 609 MB，耗时约 126 s）；`profile launch` 成功进入主菜单：日志确认 `Loading Minecraft 26.4.1 with Fabric Loader 0.20.1`、Sodium 配置加载、`Setting user: Player`、`Backend library: LWJGL version 3.4.3-snapshot`、`OpenAL initialized`、`Sound engine started`、标题界面纹理图集创建；窗口截图（`.dev-data/mc-window.png`）为 “Minecraft* 26.4.1” 主菜单欢迎界面；关闭窗口后进程 `code=0` 退出，启动器记录了退出日志。离线账号下 Realms/authlib 401 属预期。
- **Java 运行时下载**：`lumen java provision java-runtime-delta 21` 真实下载 402 个文件 / 95.8 MB（逐文件 SHA1），产物 `openjdk 21.0.13.1` 可直接运行，`lumen java list` 可见。
- **桌面端**：`pnpm e2e`（临时数据目录）覆盖：新建 Fabric 配置→解析、按名添加 sodium 并读回 `mc26.4-0.9.4-fabric`、展开手动覆盖列表（匹配/不匹配标记、通道切换）、实验性共享存储两步确认开启→确认关闭（config.json 恢复 false）、服务端新建弹窗真实加载 Paper 版本/构建、资源库重建索引；`LUMEN_E2E_DATA_DIR=.dev-data pnpm e2e` 对真实数据截图巡检（配置详情、手动覆盖、锁文件摘要、5493 对象资源库、设置、服务端）。截图位于 `packages/desktop/e2e/artifacts/`（gitignored）。
- 本轮修掉的真实问题见 `docs/PITFALLS.md`（Paper v2→v3、Fabric loader 无哈希、现代 natives 结构、natives 子目录、Mojang JRE 清单 URL、复制/共享 inode 判定、Windows `\\?\` readlink 与回退不收敛、Electron 并发初始化竞态、pnpm 12/Electron 镜像）。

### 如何运行

```bash
pnpm typecheck && pnpm test        # 类型检查 + 83 个测试（离线）
pnpm build                          # CLI + 桌面端
pnpm start                          # 桌面端（默认数据目录 %APPDATA%\LumenLauncher\data；LUMEN_DATA_DIR 可覆盖）
node packages/cli/dist/cli.mjs --help
node packages/cli/dist/cli.mjs --data-dir .dev-data profile show fabric-26-4-1   # 查看本轮真实示例
node packages/cli/dist/cli.mjs --data-dir .dev-data profile launch fabric-26-4-1 # 再次启动到主菜单
pnpm example:minimal --data-dir .example-data     # 最小示例脚本（默认 .example-data；会在结束时启动游戏）
```

- `.dev-data/` 是本轮真实下载与启动产生的数据目录（已 gitignore，含 26.4.1 资源与 `fabric-26-4-1` 配置、Java 21 运行时、启动日志、主菜单截图），可直接复用，不必重新下载 600 MB。
- 桌面端依赖 `pnpm build:desktop`；主进程/预加载由 esbuild 打包为 `out/main.cjs`、`out/preload.cjs`，渲染进程由 Vite 输出到 `out/renderer/`。图标等打包发布（electron-builder）尚未配置。

### 本轮设计决策与假设（供后续保持一致性）

- 技术栈：TypeScript + pnpm workspace；`@lumen/core` 纯 Node（仅依赖 `fflate` 解压 zip，无原生模块），CLI esbuild 单文件，桌面端 Electron + React 19 + Vite 8。`@lumen/core` 以源码（`main: src/index.ts`）被 CLI/桌面/测试直接消费，无需独立编译产物。
- 产品名 `Lumen Launcher`；包前缀 `@lumen/`；CLI 名 `lumen`；默认数据目录 Windows `%APPDATA%\LumenLauncher\data`（macOS/Linux 见 AGENTS）。
- 下载源默认 `official`（写入 `config.json` 并在 UI/CLI 可见）；下载失败自动重试并回退另一源（`mirrorCandidates`）。`--mirror` CLI 参数仅本次运行生效。
- 账号：本版本只有离线账号（用户名在设置中配置，默认 `Player`；UUID 按 Java `OfflinePlayer:<name>` MD5 v3 规则生成）。正版登录留待后续。
- 资源库主键：优先 SHA1，其次 SHA256（Paper 仅提供 SHA256）、MD5（Purpur 仅发布 MD5）。对象元数据在 `library/index.json`，引用计数在 `library/usage.json`（仅展示）。
- 实例物化布局（`.dev-data/instances/<id>/`）：`versions/<mc>/<mc>.jar`、`libraries/<maven-path>`、`assets/indexes/<id>.json`、`assets/objects/<xx>/<hash>`、`log4j2.xml`、`mods/`、`resourcepacks/`、`natives/`（启动时重建）、`logs/`、`.lumen/{materialization.json,verify-cache.json}`。默认 `copy` 每 Profile 会复制约 600 MB。
- 现代（1.19+）natives 分类器库进 classpath 由 LWJGL/JNA 自取（与 HMCL 一致，26.4.1 实测可行）；旧版 `natives` 映射仍走解压到 `java.library.path` 指向的子目录。
- 模组声明 `channel` 默认 `release`（只选 release）；`beta`/`alpha` 允许更低稳定级别并按发布日期取最新。依赖：仅 `required` 递归解析（Modrinth `version_id` 固定或按项目自动选；CurseForge `RequiredDependency`）；用户显式声明条目排在依赖之前；锁文件中 `dependencyOf` 标记依赖来源，`channel` 用于判断锁是否过期。
- 修改配置声明（MC/加载器/模组/资源包/手动覆盖）后立即重新解析；若解析失败，配置仍保存但 `locked` 被移除，错误以 toast + 面板展示，用户可展开手动覆盖修复（例如 beta-only 模组）。锁文件缺失/过期时启动前会自动重新解析。
- 实验性开关与 `shared` 策略的关系：`config.json` `experimentalSharedStorage`（默认 false）+ `sharedStorageMethod`（默认 hardlink）；Profile 的 `storage.strategy`（copy|shared）。`resolveEffectiveStrategy` 仅在开关开启且 Profile 选 shared 时生效 shared。
- 服务端：创建时复制 jar 到 `servers/<id>/`（同时在资源库登记 kind=server）；`eula.txt` 模板 `eula=false`；`acceptEula` 需 `{confirmed:true}`；未实现服务端运行/控制台（仅在 `server accept-eula` 输出启动提示）。
- 桌面端 IPC：单一 `lumen:invoke` 通道 + `ApiResult<T>`（`{ok:true,result}` / `{ok:false,error:UserFacingError}`），主进程推送 `lumen:event`（progress / launch-log / launch-state）。主进程 `LauncherContext` 单例 Promise（修复并发初始化竞态）。renderer 只 `import type` core 类型。

### 下一步建议（按优先级）

1. **正版账号（Microsoft OAuth 设备码流程）**：需要用户提供自己的 Azure 应用 Client ID（或允许使用公开客户端 ID）；离线账号保留。接入后 `auth_uuid/access_token/xuid/clientid/user_type` 已有占位符支持。
2. **Forge / NeoForge**：客户端安装（运行 installer headless 或解析 install_profile/processors）；`loaders` 与 resolver 已留出分支与 UI 提示；Forge promotions API 已确认可达（26.4.1 → 68.0.1，1.21.11 → 61.2.6）。
3. **macOS / Linux 实机验证**：内核已做平台分支；重点验证 macOS 的 `natives-macos`/`natives-macos-arm64` 双分类器、硬链接/符号链接权限与 Java 运行时布局（`Contents/Home/bin/java` 候选已写）。UI 目前视觉/行为仅在 Windows 验证。
4. **CurseForge 真 key 联调**：用真实 `x-api-key` 验证 `searchMods`/`listFiles`/`download-url`（作者禁分发时的错误路径）；确认 `slug` 搜索参数有效性。
5. **服务端运行与控制**：`ServerManager` 增加启动/停止/日志/RCON 或 stdin 控制台；Java 版本选择复用 `JavaService`；`server.properties` 可编辑。
6. **实例生命周期管理**：删除配置时可选删除实例目录；导出/导入 Profile；清理未被任何 Profile 引用的孤儿对象（必须由用户显式确认，禁止自动执行）。
7. **UI/体验**：项目图标、搜索分页与本地缓存、模组更新提示（auto 模式下解析出更新版本时高亮）、依赖关系图、安装失败项重试按钮、浅色主题、打包发布（electron-builder，含签名说明）。
8. **其他**：光影（Iris）安装支持；整合包（mrpack）导入；游戏内登录 Realms 之外的皮肤/在线验证；资源包 `map_to_resources` 旧版本兼容；旧版 `--userProperties` 等占位符细分测试。
9. 可选：把 26.4.1 更大范围冒烟（如服务端 Paper 实际启动）纳入可选的手动脚本；当前服务端创建已用单元测试（假 providers + 本地 HTTP）验证。

### 已知限制（与 CHANGELOG 一致，简表）

- Forge/NeoForge、Fabric/Forge 服务端、MSA 正版登录未实现。
- CurseForge 需用户 key，未真实联调；作者禁止分发时不会绕过。
- macOS/Linux 未实机验证；桌面端未打包安装程序。
- 复制策略按 Profile 复制完整游戏资源（约 600 MB/配置，26.4.1 实测）；这是第一阶段“默认始终走复制”的既定行为。
- 离线账号在线功能（Realms/皮肤）不可用。

### 治理提醒

- 每轮对话结束前更新本文件（`docs/HANDOFF.md`）。
- 提交规范见 `T:\Prompt\Governance\Git.md`：`git commit -m "[x.y.z] desc"`（本轮提交：`[0.1.0]` 内核、`[0.2.0]` CLI+桌面端、`[0.2.1]` 文档与示例脚本）。
- 新踩的坑追加到 `docs/PITFALLS.md`（不删旧条目）；大版本归档规则见 `T:\Prompt\Governance\Archive.md`（当前尚无 `archive/`，临时数据都在 gitignored 的 `.dev-data/`）。

---

## 这个项目是什么（原始需求，保留供参考）

你正在协助开发一个 Minecraft Java 版启动器。它面向希望管理多个游戏版本、模组和整合包的玩家，核心能力包括：

- 通过“配置（Profile）”管理游戏版本、加载器、模组和资源包；
- 用资源库按内容存储游戏本体、依赖库、模组、资源包等不可变资源；
- 自动下载游戏本体、模组和服务端；
- 在实验性开关下支持硬链接/符号链接共享存储；
- 引用计数仅用于向用户展示“某资源被多少个实例使用”，不参与自动删除或磁盘回收。

你应熟悉 Minecraft Java 版启动机制、Modrinth/CurseForge 生态、Paper/Purpur 等服务端分发方式，以及 Windows/macOS/Linux 下的文件系统行为。

## 要做什么（原始需求，保留供参考）

请分阶段实现一个可运行的启动器核心，优先保证：用户能创建 Profile、选择游戏版本与加载器、选择模组/资源包、自动下载所需资源并启动游戏。具体包括以下模块。

### A. 资源库与配置（Profile）

- 资源库按内容寻址存储不可变对象：游戏本体、libraries、assets、模组 jar、资源包等。
- 模组/资源包在 UI 中按“项目名（如 sodium）”分组，组内列出可用版本，并标记 MC 版本、加载器、release/beta 通道。
- 用户可以选择“只指定模组名”，启动器根据当前 Profile 的 MC 版本和加载器自动选出匹配的 release 版本；UI 必须显示最终选中的具体版本号，并允许用户展开手动覆盖。
- Profile 保存为可读的锁文件（JSON），记录资源引用、加载器版本、JVM 参数和用户覆盖项。
- 首次启动某个 Profile 时物化实例目录；后续启动前校验清单完整性，缺失则补下。

### B. 自动下载

- 游戏本体：支持 Mojang 版本清单解析、libraries 和 assets 下载。
- 模组：支持 Modrinth（优先，API 可直接筛选 game_versions/loaders 并解析 dependencies）和 CurseForge（需要 `x-api-key`，key 由用户在设置中配置）。
- 服务端：支持 Vanilla、Paper、Purpur、Fabric、Forge 中至少 Paper 和 Purpur，版本解析用对应官方 API，下载后校验，并生成 `server.properties` 和 `eula.txt` 模板。
- 镜像：支持官方源和 BMCLAPI 切换，默认值写在配置中，UI 可见。

### C. 实验性共享存储与引用计数

- 存储层预留“复制”和“共享只读对象（硬链接/符号链接）”两种物化策略，由内部接口切换；第一阶段默认始终走复制。
- 实验性开关开启后，用户可选择共享策略；开启时弹出警告，说明“手动修改文件可能影响其他实例，复制/移动前请先关闭共享或使用导出”。
- 引用计数在每次 Profile 变更或启动时重新扫描计算，仅用于 UI 显示“该资源被 N 个 Profile 使用”；不据此自动删除文件。
- 提供“重建索引”命令或按钮，用于修复展示计数，不执行自动清理。

### D. 启动

- 根据版本 JSON 构建 classpath、JVM 参数、主类和游戏参数。
- 正确处理 natives 解压和 Java 版本选择，至少给出错误提示。
- 启动前做轻量校验：关键文件存在、hash 匹配、加载器与 MC 版本兼容性。

## 交付与验证（原始需求）

每完成一个模块，交付：可运行的代码和必要单元测试；一个最小示例（指定 MC 版本 + 加载器创建 Profile、自动下载并启动到主菜单）；一份简短的 `CHANGELOG.md` 条目（新增能力、已知限制、实验性开关状态）。以上均已在 v0.2.0 交付（见上文交接状态）。

## 不做什么、技术约束与规范（原始需求，保留）

- 非目标：不默认启用硬链接/符号链接；不根据引用计数自动删除资源库文件；不静默接受服务端 EULA；不假设 CurseForge 可无 API key 下载。
- 技术约束：构建命令/目录约定/测试方式/输出格式写在 `docs/AGENTS.md`；所有下载校验 hash（SHA1/SHA512 视来源）且失败重试并可回退镜像；下载进度以事件/回调暴露；服务端与客户端实例目录严格分离；`eula.txt` 必须由用户显式确认后写入；实验性共享存储由独立配置开关控制（默认 false），开启时 UI 展示警告文案。
- 安全与 UX 底线：实验性功能默认关闭、开启需二次确认；自动选择版本的行为在 UI 中“可见、可覆盖”；失败时给出人类可读的错误信息和下一步建议，不静默失败。
