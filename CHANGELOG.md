# CHANGELOG

## [1.0.0] - 2026-12-25

### 界面语言：默认英文，可切换简体中文并持久化

- **配置**：`LauncherConfig` 新增 `language: 'en' | 'zh'`（默认 **`en`**，保存于 `config.json`）；`sanitizeConfig` 非法值回退英文；`ConfigPatch` 支持 `language`；CLI `config set language en|zh`。
- **设置页**：新增“语言 / Language”卡片（`LanguageCard`，`data-testid="language-en" / "language-zh"`）——点击立即生效、写入 `config.json`，下次启动保留；界面显示当前语言勾选状态。默认桌面端启动为英文。
- **界面翻译实现**：
  - 新增共享翻译模块 `packages/desktop/src/shared/i18nText.ts` + 词条表 `i18n-en.json`（约 1050 条，由界面中文源文本提取并与术语归一化/人工校对合并）；`renderer/i18n.ts` 通过 DOM 文本节点/属性（placeholder、title、aria-label、alt、option 文本）翻译与 `MutationObserver` 实现英文模式实时翻译；中文模式恢复原始中文文本，可反复切换（修复了第二次切回中文时未恢复已翻译节点的 bug）。
  - `main.tsx` 启动即启用英文；`App.tsx` 根据 `config.language` 调用 `setUiLanguage`；原生文件/目录选择框标题与筛选器名称在 `main.ts` 按当前语言翻译（`translateUiText(..., context.config.language)`）。
  - 递归扫描中英文切换时对 React 动态更新文本做原文追踪，避免重复翻译或回写错误。
- **“配置”改名“游戏配置”**：导航项、页面标题、列表标题/空状态/按钮/新建与删除确认等主要文案改为“游戏配置”（英文对应 **Game Profiles / Game Profile / New Game Profile**），使含义更明确；其余复合用法（如“当前配置”等）仍按上下文翻译为 Profile。

### Windows 可执行程序（.exe）打包

- 引入 `electron-builder` 26.18（`packages/desktop` devDependency；`pnpm-workspace.yaml` 允许 `electron-winstaller` 构建）。
- 新增打包配置（`packages/desktop/package.json` 的 `build` 字段）：
  - `appId: com.changanlu.lumen-launcher`、`productName: Lumen Launcher`、`win.target: portable (x64)`、`asar: false`、`files: out/**/* + package.json`；
  - `mac` / `linux` 也预置基础 target 配置（dmg/zip、AppImage/deb；未在对应平台构建验证）。
  - 图标：生成 `packages/desktop/build/icon.ico`（多尺寸 16–256）与 `icon.png` 并用于应用/可执行文件图标。
- **构建命令**：
  - `pnpm dist`（= `pnpm --filter @lumen/desktop dist`）：先执行 renderer/main/preload 构建，再用 `scripts/dist.mjs` 调用 electron-builder 生成 **`packages/desktop/dist-win/Lumen-Launcher-1.0.0-portable.exe`**（便携单文件 EXE，约 106 MB）+ `dist-win/win-unpacked/`（免安装目录版，含 `Lumen Launcher.exe`）。
  - `pnpm dist:dir`：只生成 `dist-win/win-unpacked/` 目录。
  - `scripts/dist.mjs` 自动使用本机已安装 Electron 二进制目录（`require('electron')` 所在 `dist`，避免重复下载 Electron）；默认设置 `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/` 以避免直连 GitHub 下载 NSIS/winCodeSign 超时（可通过环境变量覆盖）。
- 未配置代码签名证书：构建输出无签名（Windows SmartScreen 可能提示未知发布者，属于预期）。
- 版本号升至 **1.0.0**（package.json ×4、CLI、桌面端、默认 launcherVersion、User-Agent；进入首个 Release 版本）。

### 验证记录

- `pnpm typecheck`、`pnpm build` 通过；`pnpm test`：**17 个测试文件 / 165 个测试全部通过**（`profile.test.ts` 增加 `language` 默认 en / zh / 非法值回退断言）。
- **桌面端 E2E（全新临时目录，默认英文）通过**：
  - 断言默认导航为 **Game Profiles**；切换中文后导航立即变为 **游戏配置** 且 `config.json` 的 `language` 为 `zh`（截图 `smoke-10-settings-zh.png`）；切回英文后恢复 **Game Profiles** 且 `language=en`；
  - 之后再次切到中文，执行数据目录迁移并 `window.reload()`，重载后导航仍为“游戏配置”，验证下次启动保留；
  - 空库提示、Microsoft Client ID 错误等既有断言更新为英文并通过；既有主题、实验性存储、导入服务端弹窗、资源库世界页等全部通过。
  - 目检截图：默认英文的配置/设置页（`smoke-02-create-dialog.png`、`smoke-07-settings.png`）与中文设置页（`smoke-10-settings-zh.png`）显示正常。
- **打包与 EXE 启动验证**：
  - `pnpm dist` 成功生成 `packages/desktop/dist-win/Lumen-Launcher-1.0.0-portable.exe`（约 106 MB）与 `dist-win/win-unpacked/Lumen Launcher.exe`。
  - 启动便携 EXE（`LUMEN_USER_DATA_DIR` 指向临时目录）：首次解压约 10–15 秒后窗口进程 `Lumen Launcher` 出现，并成功创建 `data/config.json`（其中 `"language": "en"`）；直接启动 `dist-win/win-unpacked/Lumen Launcher.exe` 也正常初始化数据目录。测试后已结束相关进程。

### 已知限制（1.0.0）

- 界面中英文切换通过渲染层 DOM 翻译实现（中文源文本仍保留在界面代码中作为词条键）；英文模式下极少数由核心/CLI 抛出的长诊断错误信息（未收入词条表的 LauncherError 文案）可能仍显示中文，个别动态拼接短句英文语序不够自然；欢迎后续按词条表继续润色。
- 仅构建了 **Windows x64 便携 EXE**（未签名）；未生成 NSIS 安装程序/自动更新，也未在 macOS/Linux 实机构建或运行桌面端（Linux amd64 虚拟机中 `pnpm start` 未成功启动窗口，当前仅声称 Windows 10 x64 实机验证）。`mac`/`linux` 的 electron-builder 配置仅为预留，需在对应平台验证。
- 便携 EXE 首次启动需解压到临时目录（约 10–15 秒，后续启动视系统缓存而定）；`dist-win/` 目录约 300 MB，已在 `.gitignore` 中忽略，不随 Git 提交（发布 Release 时作为附件上传）。
- 无代码签名证书；SmartScreen 可能提示。Forge/NeoForge 客户端真实 GUI 启动、服务端控制台命令输入等既有事项仍在后续计划中。

## [0.9.0] - 2026-12-25

### 服务端常用配置编辑（保存后写入 server.properties 与启动命令）

- **配置模型**（`packages/core/src/server/serverConfig.ts` + `ServerManager`）：
  - `server.properties` 常用字段解析/校验/写回：`server-port`（1–65535）、`motd`（非空、无换行、≤200 字符）、`online-mode`（正版验证）、`max-players`（1–2000）、`view-distance`（3–32）、`simulation-distance`（3–32）、`difficulty`（peaceful/easy/normal/hard）、`gamemode`（survival/creative/adventure/spectator）、`pvp`、`white-list`、`enforce-whitelist`、`allow-flight`、`enable-command-block`、`spawn-protection`（0–1000）。`level-name` 只读展示，不在配置补丁中修改以免误换主世界目录。
  - 内存配置保存到 `server.json` 的 `java: { minMemoryMb, maxMemoryMb }`：最小 128–131072 MB、最大 256–262144 MB、最小不能大于最大；未设置时按 `javaMajor >= 25 → 512–4096 MB，否则 512–2048 MB` 取默认值。
  - `ServerInstance` 新增可选 `java`；`ServerDetails` 新增 `properties`（解析后的常用配置）与 `java`（生效内存配置）；`updateServerConfig(id, patch)` 先**完整校验属性与内存两部分**再落盘（属性仅在内容变化时以临时文件+重命名原子写入 `server.properties`，保留模板中的其它键如 `level-type`；`server.json` 原子写入）。校验失败抛 `SERVER_CONFIG_INVALID` 且不产生部分修改。
  - **运行中禁止修改**：`LauncherContext.updateServerConfig` 在服务端运行中抛出 `SERVER_RUNNING`（停止中的服务端退出时可能覆盖 `server.properties`，内存等启动参数也需重启后生效）。
  - **启动命令使用保存的内存配置**：`ServerRunner.start` 默认读取 `details.java` 的 `-Xms`/`-Xmx`（`--memory` 显式参数仅覆盖本次最大内存）；启动日志显示“内存 min–max MB”；`ServerManager.launchHint(details)` 默认使用保存的内存配置（修复 CLI `server accept-eula` 之前固定传 4096/2048 导致不显示保存内存的问题）。
- **桌面端 UI**（`ServerConfigDialog.tsx` + `ServersPage.tsx`）：
  - 服务端卡片新增“**服务器配置…**”按钮与配置摘要行（正版验证开/关 · 最大人数 · 显示/模拟距离 · 内存 `-Xms… -Xmx…`）；启动命令复制/显示同步使用保存的内存配置。
  - 配置弹窗包含：MOTD、端口（提示只读主世界目录）、最大人数、显示距离、模拟距离、出生点保护、难度、默认游戏模式；开关：正版验证（online-mode，说明离线风险）、PvP、白名单、强制白名单、允许飞行、命令方块；内存：最小/最大内存（MB）与**保存后启动命令预览**（`java -Xms… -Xmx… -jar … nogui` 或 Forge/NeoForge `@user_jvm_args.txt @…`）。
  - 客户端校验整数范围与最小≤最大；服务端运行中时弹窗显示警告并禁用保存。保存成功后更新卡片、提示已写入 `server.properties` 与 `server.json`。
  - 新增 IPC `servers.updateConfig`。
- **CLI**：新增 `server config <id>` 查看当前配置与生效启动命令；`server config <id> --motd … --port N --online-mode true|false --max-players N --view-distance N --simulation-distance N --difficulty … --gamemode … --pvp … --white-list … --enforce-whitelist … --allow-flight … --enable-command-block … --spawn-protection N --min-memory MB --max-memory MB` 保存修改并回显配置与新启动命令（布尔值支持 true/false/1/0/yes/no/on/off）。
- 版本号升至 **0.9.0**（package.json ×4、CLI、桌面端、默认 launcherVersion、User-Agent）。

### 验证记录

- `pnpm typecheck`、`pnpm build` 通过；`pnpm test`：**17 个测试文件 / 165 个测试全部通过**（原 163 + 新 2）。新增：
  - `server.test.ts`“读取与保存服务器常用配置”：默认值（online-mode=true、max-players=20、view/simulation=10、内存 512–2048 等）；一次 patch 修改全部属性与内存后验证返回值、`server.properties` 写入内容（保留 `level-type` 等其它键）、`server.json` 的 `java`、重新读取解析、`launchHint` 包含 `-Xms1024M -Xmx3072M`；非法值（端口 0、人数 99999、显示距离 2、非法难度、MOTD 换行、最小>最大、最小 64、混合补丁内存非法）全部抛 `SERVER_CONFIG_INVALID` 且 `server.properties` 与 `server.json` 保持原样。
  - `server-process.test.ts`“未传 memoryMb 时使用服务端保存的内存配置”：`details.java = {768, 2560}` 启动参数含 `-Xms768M -Xmx2560M`；显式 `memoryMb: 6144` 时含 `-Xms768M -Xmx6144M`。
- 桌面端 `pnpm e2e` 通过（既有流程无回归）。
- **真实 CLI 验证（`.dev-data`，验证后已删除测试服务端）**：创建 Fabric 26.4.1 服务端 → `server config` 显示默认配置与 `-Xms512M -Xmx4096M`；一次保存修改（motd=`My Fabric Server`、端口 25600、online-mode=false、最大人数 30、显示距离 12、模拟距离 8、难度 hard、模式 creative、pvp/白名单/强制白名单/允许飞行/命令方块/出生点保护 0、内存 768–2560）→ `server.properties` 对应键全部更新且保留 `level-type`，`server.json` 保存 `java: {768, 2560}`，启动命令预览为 `java -Xms768M -Xmx2560M -jar fabric-server-launch.jar nogui`；`server accept-eula` 提示同步显示 `-Xms768M -Xmx2560M`（修复前误显示 4096）；非法布尔值 `--online-mode maybe` 返回可读错误。

### 已知限制（v0.9.0）

- 配置编辑仅在服务端停止时允许（运行中服务端退出可能覆盖 `server.properties`，内存等参数需重启生效）；修改不会热加载到正在运行的进程。
- 界面未暴露 `level-name`（只读展示）与 `level-seed`、`server-ip`、`rcon`、`resource-pack` 等较少用键（可在停止后手动编辑 `server.properties`，启动器不会覆盖未改动的键；通过配置补丁保存时只更新上述常用键）。
- Forge/NeoForge 启动命令同时带 `-Xms/-Xmx` 与 `@user_jvm_args.txt`；若 `user_jvm_args.txt` 内自行写了 `-Xmx`，可能覆盖启动器保存的内存值（界面对此有提示）。
- 端口修改不检查是否与其它实例冲突（启动前仍会检查占用并报 `SERVER_PORT_IN_USE`）；不会自动迁移世界目录（`level-name` 不改）。
- 其余限制同 v0.8.x。

## [0.8.0] - 2026-12-24

### 模组 / 资源包大版本匹配（不再因 26.4 vs 26.4.1 过严拒绝）

- **匹配规则**（`modrinth/select.ts`）：
  - 新增 `majorVersionFamily(mcVersion)`：取版本号前两段数字作为大版本族（`26.4.1` → `26.4`，`26.4` → `26.4`，`1.21.11` → `1.21`，`1.20.1` → `1.20`）；`gameVersionMatch(versionList, mcVersion)` 返回 `exact` / `major` / `none`。
  - 自动匹配接受「精确匹配」或「同大版本族」版本（如模组声明 `26.4`，配置 `26.4.1` → 同族兼容）；**自动选择优先精确匹配**（`selectVersionForProfile` 先取最新精确匹配，没有时才回退到最新同族匹配），避免有精确版本时被同族较新版本抢占。
  - 加载器仍要求匹配（资源包不检查加载器）。`versionProfileMatch` 返回 `{game, loader, matches}`。
  - **移除服务端 API 的精确版本查询过滤**：Modrinth 自动解析不再向 `listVersions` 传 `game_versions`（否则 26.4 版本根本不会返回），CurseForge 自动解析与版本列表不再向 `listFiles` 传 `gameVersion`（精确过滤），统一改为客户端用大版本规则筛选；CurseForge 自动选择同样优先精确匹配。`cfFileMatches` 改用大版本匹配。
- **资源包同样适用**：自动选择允许同大版本族；例如护眼大补丸仅声明至 `26.3` 而配置 `26.4.1`（不同族）仍不会自动匹配，但可在手动覆盖中强制选择任意版本。

### 任意版本强制手动覆盖（模组与资源包）

- **解析器**（`profile/resolver.ts`）：
  - 手动固定（`mode: 'pinned'`）不再拒绝游戏版本或加载器不匹配的版本：项目归属校验（`projectId` 匹配）保留；选择任意 Modrinth 版本 / CurseForge 文件均可解析成功。
  - 不匹配原因记录到锁文件 `LockedModFile.forceReasons`（例如“所选版本未声明支持 Minecraft 26.4.1（声明支持：…）”“所选版本未声明支持加载器 fabric（声明支持：…）”）；同大版本族匹配不视为不匹配；资源包不检查加载器；本地文件导入逻辑保持不变。
  - 版本列表 DTO（`ProjectVersionOption`）新增 `matchLevel: exact | major | none` 与 `loaderMatch`（保留 `matchesProfile`），Modrinth 与 CurseForge 都返回**全部**版本供覆盖，并标记匹配级别；CurseForge 版本列表不再按当前版本过滤。
- **启动/运行警告**：`GameLauncher` 在启动日志（及 dry-run）输出“手动强制覆盖的不匹配版本”警告（含原因），但不阻止启动；服务端启动 `ServerRunner` 对服务端模组同样记录警告；真正是否报错由游戏/加载器决定。
- **桌面端 UI**（`RequirementSection.tsx` / `ServersPage.tsx`）：
  - 手动覆盖面板的版本单选框不再禁用不匹配版本：任意版本都可选择并固定为 pinned；版本行徽标显示 **精确匹配** / **大版本兼容** / **游戏版本不匹配（仍可强制选择）** / **加载器不匹配（仍可强制选择）**；提示文案说明大版本匹配与强制覆盖语义。
  - 已强制覆盖的条目在模组/资源包列表与服务端模组列表显示“强制覆盖（不匹配）”徽标及具体原因文本。
  - 样式：`.version-option.mismatch-option` 虚线边框提示（仍可点选）。
- **CLI**：`profile add-mod ... --version-id <ID> --version-number <显示名>`（以及既有手动覆盖流程）可直接固定任意版本，不再被 MC/加载器不匹配拒绝；输出锁文件与 dry-run 警告包含强制覆盖原因。
- 版本号升至 **0.8.0**（package.json ×4、CLI、桌面端、默认 launcherVersion、User-Agent）。

### 验证记录

- `pnpm typecheck`、`pnpm build` 通过；`pnpm test`：**17 个测试文件 / 163 个测试全部通过**。新增：
  - `versions.test.ts` +2：`majorVersionFamily`/`gameVersionMatch`/`versionProfileMatch`（26.4 与 26.4.1 同族、26.3 与 26.4.1 不同族、1.21.11 与 1.20.1 不同族、加载器不匹配）；自动选择优先精确匹配、无精确时回退同大版本族；资源包同样规则且 26.3 不会被 26.4.1 自动选中。
  - `integration.test.ts` 步骤 15：只声明大版本 `1.0` 的模组在配置 `1.0-test` 下自动解析成功且不产生 `forceReasons`；版本列表返回 `majoronly-v1` = `{matchesProfile:true, matchLevel:'major', loaderMatch:true}` 与 `majoronly-old` = `{matchesProfile:false, matchLevel:'none', loaderMatch:false}`；手动固定不匹配版本（MC + 加载器都不匹配）解析成功并在锁文件写入 2 条 `forceReasons`；资源包 NICERP 自动仍选精确版本 `rp1`，手动固定旧版本 `rpold1` 成功且记录 1 条 `forceReasons`。
- 桌面端 `pnpm e2e` 通过（覆盖面板截图为新版徽标；其余步骤无回归）。
- **真实 Modrinth 验证（`.dev-data`，未触碰真实用户数据目录，验证后已清理条目）**：
  - 模组 **GugleCarpetAddition（gca）**：`profile add-mod fabric-26-4-1 gca` 自动成功，选中 `v2.12.11+build.107`（声明支持 26.4，与配置 26.4.1 同大版本族）并自动解析必需依赖 `Carpet（carpet）26.4.1`。
  - 资源包 **护眼大补丸（protect-my-eyes）**：自动添加仍按预期报 `NO_MATCHING_VERSION`（最新版本仅声明到 26.3）；使用 `--version-id XxXHXHXa --version-number 26.3.261129` 手动固定成功，锁文件记录 `forceReasons: ["所选版本未声明支持 Minecraft 26.4.1（声明支持：26.3、26.1.2、...）"]`，`profile launch --dry-run` 输出“手动强制覆盖的不匹配版本”警告。验证后已从测试 Profile 移除 gca 与资源包条目（Profile 恢复为仅 Sodium）。

### 已知限制（0.8.0）

- “大版本匹配”按版本号前两段数字划分族：除了 `26.4 ↔ 26.4.1`，旧版本如 `1.21.11 ↔ 1.21.1` 也属于同一族（`1.21`），自动匹配会接受；这是放松匹配的取舍，真正不兼容仍由加载器/游戏在启动时报错，启动前日志会显示警告。
- 加载器与游戏版本不匹配的版本只允许通过**手动覆盖**选择；自动选择仍要求加载器匹配且为精确或同大版本族。必需依赖仍按当前 MC/加载器正常解析（依赖的自动匹配同样支持大版本族），若强制版本要求一个完全不可用的依赖，解析仍可能失败并给出可读错误。
- 强制覆盖仅基于 Modrinth/CurseForge 声明的版本元数据判断原因；资源包不校验 `pack_format` 与 MC 的实际兼容性（远端资源包仅按声明游戏版本判断，游戏/资源包本身可能不兼容）。
- 其余限制同 v0.7.x（备份为完整副本、服务端进程由启动器托管等）。

## [0.7.1] - 2026-12-24

### 调查结论：`level.dat` 确实不含种子（解析器正常）

- 用户提供 `H:\Minecraft\Data\instances\fabric-26-4-1\saves\20261223\level.dat` 检查结果：文件是有效的 gzip 压缩 NBT（476 字节 → 解压 611 字节，`Data` 复合标签），包含 `difficulty_settings`、`hardcore`、`spawn`、`Player` 相关字段、`DataPacks`、`LevelName=20261223`、`Version.Name=26.4.1` 等，但**整个文件中不存在 `Seed` 或 `WorldGenSettings` 字段（也不存在任何包含 `seed` 的键）**——并非 NBT 解析器错误，而是该 `level.dat` 本身未保存种子（精简/被剥离的世界数据）。
- 因此按用户要求新增**手动输入世界种子**功能，在 `level.dat` 不含种子或解析失败时使用；解析器继续对合法但不含种子的 NBT 正常返回 `seed: null`（新增对应回归测试）。

### 手动输入世界种子

- **核心**（`library/worlds.ts`、`context.ts`）：
  - `WorldRecord.manualSeed?: string`：用户手动输入的种子，**优先于**从 `level.dat` 自动读取的 `seed`（`WorldView.seed` 返回生效种子：`manualSeed ?? 自动读取`）；`scanWorlds` 重扫时通过 `WorldStore.upsert` 保留手动种子。`WorldBackupRecord` 新增 `seedManual?: boolean` 标记种子来自手动输入。
  - `normalizeManualSeed(input)`：校验并规范化 64 位有符号整数（允许前后空白与 `+` 号，拒绝空值/非整数/小数/超出 `-9223372036854775808..9223372036854775807`），错误码 `WORLD_SEED_INVALID` 并给出格式建议。
  - `setWorldManualSeed(worldId, seed | null)`：设置手动种子或清除（`null`/空 → 恢复自动读取）；`createWorldBackup(worldId, {manualSeed?})` 可在备份时直接传入并保存手动种子，备份记录优先使用手动种子（`seedManual: true`），否则从备份副本的 `level.dat` 读取。`WorldStore.setManualSeed` 持久化到 `library/worlds.json`。
  - 新增 IPC `worlds.setSeed`；`WorldBackupOptions` 新增 `manualSeed?`。
- **桌面端 UI**（`WorldsPanel`）：
  - 世界表格“种子”列：显示生效种子；手动种子带“手动”徽标；每行新增“设置种子…”（未知种子时显示“手动设置种子…”）按钮，打开种子设置弹窗（提示当前生效种子；`level.dat` 无种子时显示原因说明；仅接受 64 位整数；可“清除手动种子”恢复自动读取）。
  - 备份弹窗：若世界种子未知，显示提示“无法从 level.dat 读取世界种子（可能未包含 Seed / WorldGenSettings.seed 字段，或解析失败）”并新增“手动输入世界种子（可选）”输入框；填写后在备份前校验并保存为世界记录的手动种子，用于本次备份种子标注（留空则种子为未知）；种子非法时给出可读错误。备份表格的种子列对手动种子显示“手动”徽标。
- **CLI**：`world set-seed <世界ID> <种子>` / `world set-seed <世界ID> --clear`；`world backup <世界ID> [--force-running] [--seed <种子>]`；`world list` 手动种子显示“（手动）”；`world backups` 与备份输出标注“（手动）”。
- 版本号升至 **0.7.1**（package.json ×4、CLI、桌面端、默认 launcherVersion、User-Agent）。

### 验证记录

- `pnpm typecheck`、`pnpm build` 通过；`pnpm test`：**17 个测试文件 / 160 个测试全部通过**。`world-backup.test.ts` 新增 3 个用例：
  - 合法 NBT 但不含 `Seed`/`WorldGenSettings`（精简 `level.dat`，与用户文件结构一致）：`parseLevelDat` 不报错，`seed: null`，仍能读取 `LevelName`/`Version.Name`；
  - `normalizeManualSeed`：接受并规范化 `-648181671033107903` / `+00042` / 64 位边界值；拒绝空值、非整数、小数与越界值；
  - 无种子世界完整流程：扫描后 `seed: null` → 未手动输入直接备份 `seed: null, seedManual` 未设置 → `setWorldManualSeed('-648181671033107903')` 后生效种子与手动种子正确 → 重新扫描保留手动种子 → 备份记录 `seed: '-648181671033107903', seedManual: true` → 备份时 `manualSeed` 选项覆盖/校验（非法值报 `WORLD_SEED_INVALID`）→ 清除手动种子后恢复自动读取（无种子 world 回到未知）。
- 桌面端 `pnpm e2e` 通过（既有世界/备份区域与其余步骤无回归）。
- **真实 CLI 验证（`.dev-data`，未触碰真实用户数据目录与用户的世界文件）**：模拟用户的精简 `level.dat`（合法 NBT、无 Seed）创建 `NoSeedWorld` → `world scan` 显示“种子 未知”；`world set-seed <id> -648181671033107903` 成功；`world list` 显示“种子 -648181671033107903（手动）”；`world backup <id>` 备份记录标注种子（手动输入）；`world backups` 显示“（手动）”；`world set-seed <id> abc` 返回可读格式错误；`world set-seed <id> --clear` 恢复自动读取（未知）。验证后已清理测试世界、世界记录与备份。

### 已知限制（0.7.1）

- 手动种子只作为元数据（显示/备份标注/恢复信息），**不会修改世界文件或游戏内种子**；世界实际生成仍由游戏存档决定。
- 仅接受 64 位有符号整数种子（可带负号）；文本种子需先在游戏或工具中转换为数字种子。
- 手动种子针对资源库世界记录；已创建且种子为“未知”的备份不会自动更新，需要为世界设置手动种子后重新备份（或删除旧备份）。
- 其余限制同 v0.7.0（备份为未压缩完整副本、不计入 CAS 对象统计、来源运行检测仅限启动器托管进程等）。

## [0.7.0] - 2026-12-24

### 世界纳入资源库类型下拉框

- 资源库页类型下拉框（`全部类型` / 各类对象）新增 **世界** 选项（`world`）：选择后主卡片内直接显示世界管理面板（不再作为独立卡片缀在所有资源列表后面）。搜索框复用为按世界名称、来源、种子、MC 版本、路径过滤（备份也支持同一搜索词过滤）；对象专属的“仅多个 Profile 使用 / 仅校验异常”选项在世界视图下隐藏。
- 世界记录表格新增 **种子** 列与来源“运行中”徽标（来源配置/服务端正在运行时显示，提醒备份与导入会被限制）；保留路径引用可用状态（`可用/不可用`）与操作：导入到配置、导入到服务端、**备份…**、移除记录。
- 新增 IPC：`worlds.backup`、`worlds.backups`、`worlds.deleteBackup`、`worlds.restoreBackupProfile`、`worlds.restoreBackupServer`；`shared/api.ts` 导出 `WorldBackupView`。

### 世界备份：副本保存在资源库，标注种子/体积，运行中风险提示

- **核心**（`packages/core/src/library/worlds.ts` + `worldNbt.ts` + `context.ts`）：
  - 新增 `WorldBackupStore`：备份副本保存在 `<资源库目录>/world-backups/<备份ID>/world/`，索引写入 `world-backups/index.json`（记录 `id`、世界名、来源类型/ID/名称、原路径、创建时间、**种子**、**体积 `sizeBytes`**、**文件数**、MC 版本/加载器、是否 `forcedWhileRunning`）。备份是完整未压缩副本（体积≈世界大小），随资源库目录迁移；不进入 CAS `objects/`，不参与引用计数与“重建索引”清理。
  - 新增 `parseLevelDat` / `readLevelDatInfo`（`library/worldNbt.ts`）：解析 `level.dat`（gzip 或原始 NBT），支持 `Data.Seed` 与 **`Data.WorldGenSettings.seed`**（1.16+ 现代世界），64 位长整型用 `BigInt` 转字符串避免精度丢失；同时提取 `LevelName`、`Version.Name`。读取失败返回 `seed: null`，不影响扫描/备份。`scanWorlds` 与 `WorldView` 现在返回/持久化种子；`WorldView` 新增 `seed`、`sourceRunning`。
  - `createWorldBackup(worldId, {allowRunning?})`：复制世界到资源库，完成后从备份副本的 `level.dat` 读取种子，并记录复制统计出的体积/文件数。**来源配置的游戏或来源服务端正在运行时默认拒绝**（`WORLD_SOURCE_RUNNING`，附风险说明与强制备份建议）；用户确认风险后传 `allowRunning: true` 才强制备份，并在记录中标注 `forcedWhileRunning`。仍会检查来源可用与 `level.dat`。
  - `listWorldBackups()`（含备份路径与可用性）、`deleteWorldBackup(backupId)`（仅删除资源库中的备份副本与索引记录，不影响原始世界，删除前 UI 二次确认）、`restoreWorldBackupToProfile(backupId, profileId, {targetName?, overwrite?})`、`restoreWorldBackupToServer(backupId, serverId, {overwrite?})`（复用目标存在默认拒绝/显式覆盖/同位置拒绝/目标运行中拒绝 `GAME_RUNNING`/`SERVER_RUNNING` 与进度回调）。
- **桌面端 UI**（`WorldsSection.tsx` 重构为 `WorldsPanel`）：
  - 每个世界行新增 **备份…**：点击打开备份弹窗，展示来源、世界种子、目录与备份位置说明；若 `sourceRunning` 则显示风险提示横幅与必勾选确认“我了解风险，仍要强制备份运行中的世界”，按钮变为“强制备份（来源运行中）”；后端若在打开后才检测到运行中也会切换为风险确认状态。备份完成后 toast 标注种子、体积、文件数，并刷新世界与备份列表。
  - 世界表格下方新增“**资源库中的世界备份**”表格：显示备份名称/ID/MC/加载器、来源（带“运行中强制备份”徽标）、**种子**、**体积与文件数**、创建时间，以及恢复到配置…、恢复到服务端…、删除备份（危险操作二次确认）；无备份时显示引导提示；备份总数与总占用随列表显示。
  - 导入/恢复弹窗复用同一目标选择、目标文件夹名（配置）、覆盖勾选与进度条流程。
- **CLI**：新增 `world backup <世界ID> [--force-running]`（输出备份 ID、种子、体积 MB、文件数、来源、位置，强制备份时提示风险注意）、`world backups`、`world restore <备份ID> <profileId> [--name] [--overwrite]`、`world restore-server <备份ID> <serverId> [--overwrite]`、`world delete-backup <备份ID>`；`world scan/list` 输出世界种子与来源运行中标记。
- 版本号升至 **0.7.0**（package.json ×4、CLI、桌面端、默认 launcherVersion、User-Agent）。

### 验证记录

- `pnpm typecheck`、`pnpm build` 通过；`pnpm test`：**17 个测试文件 / 157 个测试全部通过**。新增 `packages/core/test/world-backup.test.ts`（7 个）：
  - NBT/level.dat 解析：`Data.Seed`（64 位大整数 `1234567890123456789` → 字符串）、`Data.WorldGenSettings.seed` 负数回退、`LevelName`/`Version.Name`、损坏数据返回 `seed:null`、`readLevelDatInfo` 读目录/缺失返回 null；
  - 扫描记录种子与 `sourceRunning=false`；备份实际复制到 `library/world-backups/<id>/world`，记录种子/体积/文件数/来源，索引写入 `world-backups/index.json`，`listWorldBackups` 可用；
  - 模拟来源运行中：默认拒绝 `WORLD_SOURCE_RUNNING` 且不产生半成品备份，`allowRunning:true` 强制备份并记录 `forcedWhileRunning`；服务端世界备份记录服务端种子；
  - 备份恢复到配置（改名、目标存在拒绝、`overwrite` 覆盖）、恢复到服务端（目标存在拒绝/`overwrite`、目标服务端运行中 `SERVER_RUNNING` 拒绝）、删除备份仅删除资源库副本与索引且原始世界保留、找不到备份报 `WORLD_BACKUP_NOT_FOUND`。
  - 原 150 个测试全部保持通过。
- 桌面端 `pnpm e2e`（全新临时目录）通过并更新：验证资源库类型下拉框包含“世界”选项，选择后显示 `worlds-panel`、扫描按钮与 `world-backups-section` 并截图 `smoke-19-library-worlds-tab.png`；原有对象列表、迁移等步骤通过。
- **真实 CLI 验证（`.dev-data`，未触碰真实用户数据目录）**：创建带合法 NBT `level.dat`（种子 `9876543210123456`）的测试世界 → `world scan` 正确显示种子并只记录路径；`world backup` 在 `library/world-backups/wb_…/world/` 创建真实副本并输出种子、体积、文件数、来源与位置；`world backups` 列出备份；`world restore <备份ID> forge-1-21-test --name RestoredBackupWorld` 成功恢复（level.dat 与 region 文件完整）；`world delete-backup` 删除备份副本与记录。验证后已清理测试世界、恢复出的世界副本、世界记录与备份目录。

### 已知限制（0.7.0）

- 世界备份为**完整未压缩副本**（体积约等于世界目录大小，可能占用较多磁盘）；没有增量/差异备份、自动定时备份或备份数量上限；删除备份不可恢复（会先二次确认）。
- 种子读取支持原版/大多数服务端使用的 `level.dat` NBT（`Data.Seed` 或 `Data.WorldGenSettings.seed`，gzip 或未压缩）；若加载器/模组改写或不生成该字段，显示“未知”。参考世界（路径引用）只读取种子，不统计体积；只有备份记录体积与文件数。
- 备份副本保存在资源库目录的 `world-backups/` 下，但不属于 CAS `library/objects`，因此不计入资源库统计“对象总数/占用空间/引用计数”，也不受“重建索引”管理（不会被其删除）。
- 运行中强制备份仅记录并提示风险，不保证存档一致性（区域文件可能仍在写入）；建议关闭来源后再备份。来源运行状态来自当前启动器托管的进程（外部启动的游戏/服务端不会被识别为运行中）。
- 其余限制同 v0.6.x（服务端进程由启动器托管、控制台只读、资源包不导入服务端等）。

## [0.6.1] - 2026-12-24

### 修复：从游戏配置导入服务端时所有模组显示“未知”

- **原因**：对话框只在渲染进程里读取 `Requirement.local.side ?? profile.locked.mods[].side`，对旧配置/旧锁文件（v0.5.0 之前解析或未保存 side 的条目）这些字段不存在，于是全部退回“未知”；而资源库页面在 v0.5.0 已通过补全资源库元数据/读取文件正确得到适用侧，导入服务端时后端也会再解析/过滤，所以出现“窗口全未知、资源库与导入结果正常”的不一致。
- **修复**：把适用侧解析收敛到后端唯一入口 `LauncherContext.resolveRequirementSide()` 并公开 `getProfileModSides(profileId)`（IPC `profiles.modSides`）：
  1. `local.side` → 2. 锁文件 `LockedModFile.side` → 3. 资源库索引元数据（本地条目 sha1 / 锁定文件 sha1 的 `side`）→ 4. 读取资源库中的文件调用 `inspectImportMetadata`（Fabric environment / 旧 mcmod.info 等）→ 5. Modrinth 项目 `client_side`/`server_side`（按项目缓存；离线或失败按未知处理）。CurseForge / 本地 Forge·NeoForge 无侧信息时仍如实显示“未知”。
  - `importProfileToServer` 也复用同一解析方法（带缓存），过滤结果与窗口显示保持一致。对话框打开/切换配置时调用 `profiles.modSides`，加载期间显示“正在解析模组适用侧…”，失败时回退到锁文件/本地元数据并提示（默认按未知保留）。

### 新功能：每个模组使用“是-否”滑块选择是否保留

- **对话框**（`ImportProfileServerDialog.tsx`）：每个模组行新增“保留” **是 / 否 滑块开关**（默认：仅客户端 = 否，其它 = 是）；用户可以提前对任意模组切换保留/不保留：
  - 仅客户端模组切为“是” → 标记“强制保留”，提示启动时若不匹配将由服务端/加载器报错（本地条目会写入 `allowIncompatible` 与原因）；
  - 双端/仅服务端/未知模组可切为“否”手动排除；
  - 行内与顶部摘要实时显示：将保留 X 个（其中强制保留 Y 个）· 不保留 Z 个（仅客户端默认过滤 A 个 · 手动关闭 B 个）· 资源包 N 个不导入。
- **后端**：`ImportProfileToServerInput` 新增 `keepMods?: string[]` / `excludeMods?: string[]`（按 project / projectId / `source:project` / `source:projectId` / title / 本地 modId 匹配；`forceKeep` 保持兼容用于强制保留仅客户端模组）；`keepMods` 优先于 `excludeMods`。`ImportProfileToServerResult` 新增 `excludedMods`（非客户端但被用户手动关闭的模组）；仅客户端未保留仍归类 `skippedClientMods`。进度/汇总/CLI 输出均包含手动排除数量。
- **CLI**：`server import-profile <profileId> [--name <名称>] [--force-keep <项目名>]... [--exclude <项目名>]...` 支持手动排除模组并打印排除清单。
- 桌面端导入完成 toast 汇总更新为“保留 X 个（强制保留 Y 个）、不保留 Z 个（仅客户端默认过滤 A · 手动关闭 B）、资源包 N 个”。

### 验证记录

- `pnpm typecheck`、`pnpm build` 通过；`pnpm test`：**16 个测试文件 / 150 个测试全部通过**。新增 `packages/core/test/profile-import-sides.test.ts`（2 个）：
  - `getProfileModSides`：本地条目缺 `local.side` 时从资源库索引元数据（side=server）与资源库文件内容（Fabric environment=client）解析，Modrinth 条目在旧锁文件无 side 时通过项目 `client_side/server_side` 解析为 client（mock fetch 验证发起 `/v2/project/...` 请求）；已带 `local.side` 且无需网络的情况直接命中。
  - `keepMods` / `excludeMods` 逐模组选择：强制保留仅客户端、手动排除双端/仅服务端模组、仅客户端默认过滤；本地强制保留写入 `allowIncompatible`；`excludedMods` / `skippedClientMods` / `forcedKeptMods` / `importedMods` 分类正确。
- 桌面端 `pnpm e2e`（全新临时目录）通过并更新检查：打开“从配置导入服务端”对话框后等待适用侧解析完成，断言模组行不再显示“未知”（sodium 应显示为仅客户端），点击“是/否”滑块后顶部摘要发生变化并截图 `smoke-16-import-profile-server-dialog.png`。
- 现有 148 个测试全部保持通过；未改动用户真实数据目录。

### 已知限制（0.6.1）

- 仅客户端/仅服务端的判定仍受元数据来源限制：本地/资源库中的 Forge/NeoForge 模组（`mods.toml` 无标准侧字段）与 CurseForge 模组显示“未知”（默认保留，可手动关闭）；旧锁文件且离线时 Modrinth 模组无法联网取侧信息也会显示未知。
- 对话框打开/切换配置时会按需请求 Modrinth 项目接口补全缺失的 side（每个未知项目一次，带缓存）；网络较慢时“正在解析模组适用侧…”会短暂停留。
- 资源包仍一律不导入服务端，暂不支持用滑块强制保留资源包。

## [0.6.0] - 2026-12-24

### 服务端进程管理（在启动器内直接/后台启动与停止）

- **核心 `ServerRunner`**（`packages/core/src/server/serverRunner.ts`）：
  - `startServer(id, {memoryMb})`：校验 EULA 已显式同意（未同意抛 `EULA_CONFIRMATION_REQUIRED`）、端口空闲（`SERVER_PORT_IN_USE`，给出修改 `server.properties` 或关闭占用程序的建议）、启动文件存在（`SERVER_FILES_MISSING`），通过 `JavaService.ensureJava` 选择/准备对应 Java，然后在服务端目录下以子进程（`nogui`，`windowsHide`）后台启动。jar 型（Vanilla/Paper/Purpur/Fabric）使用 `-jar <jar> nogui`；Forge/NeoForge 使用 `@user_jvm_args.txt @libraries/.../win_args.txt|unix_args.txt nogui`（`-Xms/-Xmx` 由启动器传入，可用 `memoryMb` 覆盖）。
  - 实时收集 stdout/stderr（去除 ANSI 颜色），保留最近 300 行到进程状态、同时写入 `<serverDir>/logs/lumen-server-<时间戳>.log`；识别 `Done (...)` 行把状态从 `starting` 切到 `running`；就绪前异常退出标记 `failed` 并保留可读错误与退出码；检测 `FAILED TO BIND TO PORT`。
  - `stopServer(id, {timeoutMs, force})`：默认向控制台 stdin 写入 `stop` 命令优雅停止，等待退出（默认 20s），超时后强制结束；`force:true` 直接结束进程。`sendServerCommand`、`status`、`listRunningServers`、`waitForServerExit`、`stopAllServers`、`killServerProcesses` 同步提供。
  - 桌面端通过 `lumen:event` 推送新的 `server-log` / `server-state` 事件（`shared/api.ts`），刷新/切换页面后仍可从 `servers.running` 恢复运行中状态与最近日志；应用退出（`before-quit`）时会先尝试优雅停止所有运行中的服务端（5s 超时后强制结束），避免遗留孤儿进程。数据目录切换在存在运行中服务端时被拒绝（`DATA_DIR_BUSY`）；运行中的服务端不可被删除（`SERVER_RUNNING`）。
- **桌面端 UI**（`ServersPage.tsx`）：
  - 每个服务端卡片新增 **启动服务器（后台）** 按钮（需先同意 EULA；否则禁用并提示）、**停止服务器…** 按钮（二次确认，说明发送 `stop` 命令与超时强杀）、状态徽标（启动中/运行中/停止中/启动失败）、失败原因横幅、端口徽标与监听信息（端口 / level-name）、可折叠的**服务端控制台**（状态、PID、端口、日志文件路径、最近输出自动滚动到底部）。运行中禁用删除按钮。
  - 新增 IPC：`servers.start`、`servers.stop`、`servers.status`、`servers.running`、`servers.sendCommand`。
- **CLI**：`lumen server start <id> [--memory MB]` 前台流式输出服务端日志，识别就绪/失败状态，`Ctrl+C` 发送 `stop` 优雅停止；退出码反映失败状态。

### 服务端端口分配与自动避让（回答原问题）

- **之前的行为**：创建任何服务端都写死 `server-port=25565`（`SERVER_PROPERTIES_TEMPLATE`），多个实例不会自动避让，需要手工修改各自的 `server.properties`。
- **本轮实现**（`packages/core/src/server/ports.ts` + `ServerManager`）：
  - 创建服务端时从 **25565** 起，自动选择第一个「未被已有服务端实例的 `server.properties` 占用，且系统 0.0.0.0 上可绑定」的端口（`allocateServerPort`），写入该实例的 `server.properties`（`setServerPort`），创建进度会提示“已分配服务端端口 N（自动避让已占用端口）”；因此由启动器创建的多个实例默认依次为 25565、25566、25567…，手动改过端口的实例也会被尊重并避让。
  - `ServerDetails` 新增 `port`（从 `server.properties` 解析，缺失/非法回退 25565）与 `levelName`（`level-name`，缺失回退 `world`）。
  - 每次启动前再次探测端口；若被外部程序或手动改成相同端口的另一个实例占用，拒绝启动并报 `SERVER_PORT_IN_USE`（提示端口号、修改 `server.properties` 的 `server-port` 或关闭占用程序）。端口探测可通过 `ServerManagerOptions.isPortAvailable` 注入（单测使用）。

### 从游戏配置导入服务端（保留版本/加载器，过滤客户端内容，可强制保留）

- **核心 `LauncherContext.importProfileToServer({profileId, name?, forceKeep?})`**：
  - 保留 Profile 的 Minecraft 版本、加载器类型（vanilla/fabric/forge/neoforge → 对应服务端类型）与加载器版本（`locked.loader.version ?? loader.version`）；创建服务端实例（同样自动分配空闲端口、生成 `server.properties` 与 `eula=false` 模板，EULA 仍需显式确认）。
  - 遍历 Profile 声明的模组（`profile.mods`，不含锁文件中自动依赖）：按 `local.side → 锁文件 LockedModFile.side（Modrinth）→ 读取资源库本地文件元数据` 判定适用侧；**仅客户端模组默认过滤**（记入 `skippedClientMods`），仅服务端/双端/未知模组保留并调用 `addServerMod` 导入（自动解析匹配服务端 MC/加载器版本与必需依赖）。**资源包全部跳过**（服务端不加载客户端资源包，记入 `skippedResourcepacks`）。
  - `forceKeep`（匹配 project / projectId / `source:project` / title / 本地 modId）：强制保留指定的仅客户端模组；本地条目会记录 `allowIncompatible: true` 与原因“仅客户端模组（导入服务端时由用户强制保留）”，启动时若不匹配由服务端/加载器报错。返回 `{server, importedMods, forcedKeptMods, skippedClientMods, skippedResourcepacks, failedMods}`；某个模组解析/导入失败不会中断整体流程，失败原因收集到 `failedMods`。
  - 新增 IPC `servers.importProfile`。
- **桌面端 UI**：服务端页新增“**从配置导入服务端…**”按钮与对话框（`ImportProfileServerDialog.tsx`）：选择来源配置（显示 MC 版本与加载器/版本）、可编辑新服务端名称、列出每个模组的适用侧徽标及处理方式（服务端/双端/未知保留；仅客户端默认过滤并提供“强制保留”复选框）；提示资源包不导入；创建/安装进度条；完成后 toast 汇总（保留/过滤/强制保留/资源包数量）并逐条提示失败的模组。
- **CLI**：`lumen server import-profile <profileId> [--name <名称>] [--force-keep <项目名>]...`，输出保留/强制保留/过滤清单与失败模组警告。

### 资源库世界管理（只扫描记录路径，目标发起复制）

- **核心**（`packages/core/src/library/worlds.ts` + `context.ts`）：
  - 世界引用索引保存在 `<资源库根目录>/worlds.json`（随资源库目录移动；不保存/不复制世界文件）。`WorldRecord` 记录 `id`（`w_<sha1(来源+相对路径)前12位>`）、名称、`sourceKind: profile | server`、`sourceId`、相对路径（配置为 `saves/<文件夹>`，服务端为 `level-name` 目录）、`folderName`、MC 版本、加载器、`scannedAt`、`lastPath`（仅展示/排查，实际按来源动态解析）。
  - `scanWorlds()`：**只扫描并记录路径**——遍历全部 Profile 实例的 `saves/*`（含自定义实例目录）与已安装服务端的主世界目录（`level-name`），仅检查是否存在 `level.dat`，不读取/哈希/复制世界文件，不计算大小；重复扫描更新记录（`added/updated/scanned`）。来源被删除或目录缺失时记录保留但标为不可用。
  - `listWorlds()`：动态解析每个记录的当前路径（Profile 实例目录 / 服务端目录）并标注 `available`、`sourceLabel`；`removeWorld(id)` 只移除记录，不删除任何世界文件。
  - `importWorldToProfile(worldId, profileId, {targetName?, overwrite?})`：由目标配置发起复制到 `<实例目录>/saves/<名称>`（默认世界名，可改名；`copyDirectory` 递归复制并提供进度，返回文件数与字节数）。目标已存在默认拒绝（`WORLD_TARGET_EXISTS`，建议改名或显式 `overwrite`，覆盖会先删除目标世界文件夹，不可撤销）；来源与目标相同拒绝（`WORLD_SAME_LOCATION`）；来源不可用/缺 `level.dat` 报 `WORLD_SOURCE_MISSING`；来源配置游戏运行中或来源/目标服务端运行中拒绝对应操作（`GAME_RUNNING` / `SERVER_RUNNING`）。
  - `importWorldToServer(worldId, serverId, {overwrite?})`：复制到服务端 `<serverDir>/<level-name>`；安全校验与覆盖语义同上；目标服务端或来源服务端/配置运行中时拒绝，避免复制写入中的存档。
  - 新增 IPC：`worlds.scan`、`worlds.list`、`worlds.remove`、`worlds.importProfile`、`worlds.importServer`。
- **桌面端 UI**：资源库页新增“**世界（路径引用）**”区域（`WorldsSection.tsx`）：说明只记录路径；**扫描配置与服务端世界** 按钮；世界表格（名称/ID/MC/加载器、来源配置或服务端、可用状态、当前解析路径、操作）；每行提供“导入到配置…”、“导入到服务端…”、“移除记录”；导入弹窗可选择目标配置/服务端（配置可改目标文件夹名）、勾选“若目标已存在则覆盖（不可撤销）”、显示复制进度条，完成后提示目标路径与文件数/大小。
- **CLI**：`world scan`、`world list`、`world remove <id>`、`world import-profile <世界ID> <profileId> [--name <文件夹名>] [--overwrite]`、`world import-server <世界ID> <serverId> [--overwrite]`（支持世界 ID 唯一前缀）。
- 版本号升至 **0.6.0**（package.json ×4、CLI、桌面端、默认 launcherVersion、User-Agent）。

### 验证记录

- `pnpm typecheck` 通过；`pnpm test`：**15 个测试文件 / 148 个测试全部通过**。新增：
  - `packages/core/test/server-process.test.ts`（7 个）：端口解析/写入/自动分配；`ServerRunner` EULA 与端口占用拒绝；mock 子进程启动（参数 `-Xmx`/`-jar`/`nogui`、cwd）、识别 `Done` 切换运行中、状态/日志回调与日志文件、重复启动拒绝、`stop` 写入 stdin `stop\n` 并优雅停止、就绪前异常退出记录 `failed` 与日志；`importProfileToServer` 保留版本/加载器、过滤仅客户端模组与资源包、按标题强制保留并写入 `allowIncompatible`/原因。
  - `packages/core/test/worlds.test.ts`（3 个）：扫描 Profile 与服务器世界只写 `library/worlds.json` 不复制 level.dat、重复扫描更新计数；Profile→Profile 复制、目标已存在拒绝、改名、`overwrite` 覆盖、同位置拒绝；Server↔Profile 双向复制、服务端目标覆盖、移除记录不删文件、来源缺失显示不可用与 `WORLD_SOURCE_MISSING`。
  - `server.test.ts` 更新 makeManager 注入端口探测并新增“多个服务端实例自动分配 25565/25566 并避让手动修改端口”测试。原 137 个测试全部保持通过。
- `pnpm build`（CLI + 桌面端）通过；桌面端 `pnpm e2e`（全新临时数据目录）通过，新增步骤：服务端页打开“从配置导入服务端”对话框并截图 `smoke-16-import-profile-server-dialog.png`；资源库页检查世界管理区域存在。
- **真实 CLI / 进程验证（`.dev-data`，未触碰真实用户数据目录）**：
  - `server import-profile fabric-26-4-1 --name "Imported Fabric Server"`：真实运行 Fabric 安装器创建 26.4.1 服务端（Fabric 0.20.1，自动分配端口 25565），保留双端模组 `Demo Both Sides`，自动过滤仅客户端 `sodium` 与 `Demo Client Only`（输出过滤清单）。随后 `server accept-eula … --yes`，并用真实 `LauncherContext.startServer` 以 Java 25 启动该服务端：日志出现 `Starting Minecraft server on *:25565`、`Done (2.385s)! For help, type "help"`（状态 running）；调用 `stopServer` 后日志停止并优雅退出（`exitCode 0`，状态 stopped）。验证完成后已删除该测试服务端并清理测试 Profile 中的本地测试模组。
  - `world scan`：扫描到该服务端主世界 `world` 并只写入 `library/worlds.json`（路径引用）；`world import-profile <id> forge-1-21-test --name ImportedServerWorld` 由目标配置发起复制（26 个文件，2.1 MB，含 level.dat/region 等）；再次导入无 `--overwrite` 报 `WORLD_TARGET_EXISTS` 与可读建议，带 `--overwrite` 成功覆盖；`world remove` 只移除记录不删除世界文件。验证后已删除临时世界副本、移除世界记录并清理测试服务端。
- `.dev-data` 中保留的测试 Profile（`fabric-26-4-1` 仅 sodium、`forge-1-21-test`、`neo-26-test-2` 等）与资源库测试对象均为 gitignored 开发数据。

### 已知限制（0.6.0）

- 服务端由**启动器进程托管**：桌面端关闭启动器时会先尝试优雅停止（最多 5s 后强制结束），不会作为系统服务/守护进程继续运行；CLI `server start` 为前台流式运行（Ctrl+C 优雅停止），没有跨进程的后台 `server stop` 命令；同一实例同一时间只运行一个进程。
- 桌面端控制台只读（可查看最近输出与日志文件），暂未提供向控制台输入命令的 UI（核心已有 `sendServerCommand`/IPC `servers.sendCommand`）；未实现 RCON、自动重启、崩溃看门狗。
- 从配置导入服务端时：所有资源包一律跳过（服务端不使用客户端资源包，暂不支持强制保留资源包）；强制保留的远程模组（Modrinth/CurseForge）不会写入 `allowIncompatible` 标记（仅本地条目写入；是否报错仍由服务端/加载器决定）；`forceKeep` 只对仅客户端模组生效（其余默认保留）；某个模组失败不会回滚已创建的服务端，失败项在结果中列出。
- 世界管理只记录路径引用：`saves` 下需要存在 `level.dat` 才会被扫描到；主世界/服务端世界只识别 `level-name` 目录（不单独管理 nether/end 等维度目录）；导入是整目录复制（不读取/统计总大小，因此进度只有已复制字节数）；跨 Minecraft 版本复制不做版本转换（由游戏自行升级或拒绝）；同一世界复制到多个位置后重新扫描会出现多条路径记录；`overwrite` 会先永久删除目标世界文件夹；来源/目标配置或服务端运行中时拒绝复制。
- 其余沿用：Forge/NeoForge 真实 GUI 启动待确认、Paper/Purpur 插件管理未实现、CurseForge 真 key 未联调、macOS/Linux 无实机验证、打包安装程序未做。

## [0.5.0] - 2026-12-24

### 模组适用侧标注（仅客户端 / 仅服务端 / 双端 / 未知）

- **可识别的来源**：
  - Fabric `fabric.mod.json` 的 `environment`（`client` → 仅客户端，`server` → 仅服务端，`*` 或缺失 → 双端）；
  - Quilt `quilt.mod.json` 的 `minecraft.environment` / `environment`（缺省 → 未知）；
  - 旧版 `mcmod.info` 的 `clientSideOnly` / `serverSideOnly` 标记；
  - Modrinth 项目的 `client_side` / `server_side`（`required` / `optional` 视为支持，`unsupported` 视为不支持：仅客户端/仅服务端/双端/未知），在解析模组时写入锁文件 `LockedModFile.side`，并可在项目搜索结果的徽标中直接看到；
  - Forge / NeoForge 的 `mods.toml` 没有标准的模组级侧字段（依赖项的 `side` 不等于模组自身侧），因此默认标注为 **未知**；无法判断格式（Quilt/旧 Forge 等）也标注未知。
- **资源库标注**：`LibraryObjectMeta` 新增可选字段 `side`（`client` / `server` / `both` / `unknown`，模组必有）、`modId`、`version`、`format`。
  - 本地导入（`importLocalFile` / `importFileToLibrary`）与从资源库导入时写入/补全这些字段；
  - 远程 Modrinth 模组在安装器登记资源库对象时由锁文件带入 `side`，并带上 `version` 与（本地）元数据；
  - 对旧版本已入库、缺少 `side` 的模组对象：`listLibraryFiles` / 检查/导入时读取对象内容调用新的 `inspectImportMetadata` 补全并写回索引（`unknown` 也会缓存，避免重复读取）；`registerObject` 改为只在字段有定义时覆盖，防止后续登记把已有 `side/modId/version/format` 抹掉。
  - 桌面端资源库表格模组行显示适用侧徽标与 `modId 版本`；`library list` 同样显示；服务端/配置的模组列表项也显示适用侧徽标（有值时）。
- **导入检查使用适用侧**：`ImportTarget.environment`（默认 `client`）区分客户端 Profile 与服务端；仅客户端模组用于服务端、仅服务端模组用于客户端时，会在检查结果中给出“模组适用侧不匹配”的不兼容原因，默认拒绝，仍可通过勾选确认 / `--force` **强制导入**（由游戏/加载器决定是否报错）。本地文件导入、从资源库导入（Profile 与服务端）均生效；`inspectImportMetadata` 只读元数据不做兼容性检查。

### 从资源库导入模组 / 资源包（无需联网搜索或手动选本地路径）

- **核心 API**（`LauncherContext` / `ServerManager`）：
  - `listLibraryFiles(kind)`：列出资源库中 `mod` / `resourcepack` 对象（含 `side`、`modId`、`version`、`format`、来源、大小、哈希），旧模组对象自动补全侧信息；
  - `importFileToLibrary(filePath)`：把本地文件保存到资源库（自动识别模组/资源包与适用侧/元数据），不关联任何 Profile/服务端；
  - `inspectLibraryImport(profileId, kind, hash)` / `importLibraryObject(profileId, kind, hash, {force})`：按哈希从资源库检查并导入到 Profile；
  - `ServerManager.inspectServerLibraryMod(id, hash)` / `importServerLibraryMod(id, hash, {force})`：按哈希从资源库检查并导入到 Fabric/Forge/NeoForge 服务端的 `mods/`；
  - 从资源库导入与本地文件导入共用同一套检查、强制导入与 `source:'local'` 条目（`Requirement.local` 记录 `side` 等元数据；锁文件 `LockedModFile.side` 与 `local.side` 同步）；不兼容（版本/加载器/适用侧/资源包格式）默认拒绝，`force` 强制导入并在启动日志/界面给出警告。
  - 资源库对象若仅以非 SHA1 哈希算法入库（如 sha256/sha512），导入为本地条目时会自动补写一份 SHA1 对象，保证锁文件以 SHA1 为主键的本地条目可安装；资源库对象名若为展示标题（远程模组），会依据 `modId`/版本生成安全文件名（如 `sodium-0.9.4+mc26.4.jar`），资源包生成/保留 `.zip` 文件名。
- **桌面端**：
  - 新增 `LibraryPickerDialog` 资源库选择弹窗（搜索、侧徽标、检查并导入）；配置页“模组/资源包”区块新增“从资源库导入模组/资源包”按钮，走检查结果弹窗（`LocalImportDialog`，不兼容需勾选强制导入）；加载器为原版时模组仍禁用，资源包可用；
  - 服务端模组面板新增“从资源库导入模组…”按钮（仅 Fabric/Forge/NeoForge 服务端显示），同样先检查并展示适用侧/版本/加载器不兼容原因；
  - 资源库页新增“导入本地文件到资源库…”按钮（`dialog.pickFile` → `library.importFile`）与模组侧徽标；提示资源库文件可在配置/服务端中直接复用；
  - 新增 IPC：`library.files`、`library.importFile`、`profiles.inspectLibraryImport`、`profiles.importLibraryObject`、`servers.inspectLibraryMod`、`servers.importLibraryMod`。
- **CLI**：`library import <本地文件>`、`library list [mod|resourcepack] [--limit N]`、`profile import-library <id> <资源库哈希> [--kind mod|resourcepack] [--force]`、`server import-library-mod <id> <资源库哈希> [--force]`（支持唯一哈希前缀；输出识别格式、modId/版本、适用侧与不兼容原因）。
- 版本号升至 **0.5.0**（package.json ×4、CLI、桌面端、默认 launcherVersion、User-Agent）。

### 验证记录

- `pnpm typecheck` 通过；`pnpm test`：**13 个测试文件 / 137 个测试全部通过**（新增 `packages/core/test/library-mods.test.ts` 9 个用例：Modrinth/Fabric 适用侧映射与标签、Fabric 模组检查记录 side、元数据读取跳过兼容检查、适用侧不匹配作为不兼容原因、旧 `mcmod.info` clientSideOnly/serverSideOnly 与 Forge 默认未知、资源库文件名选择、资源库元数据保存与登记不覆盖已有字段、服务端从资源库导入兼容/强制/重复/哈希不存在/类型不符）；原 128 个测试全部保持通过。
- `pnpm build`（CLI + 桌面端）通过；桌面端 `pnpm e2e`（全新临时数据目录）通过，并新增“从资源库导入模组”空库选择弹窗与资源库页导入按钮检查步骤（截图 `smoke-06-library-picker-empty.png` 等）。
- **真实 CLI 验证（`--data-dir .dev-data`，不触碰真实用户数据目录）**：
  - `library list mod`：旧对象 `Sodium`（远程下载、之前无侧信息）自动读取 `fabric.mod.json` 标注为 **[仅客户端]** 并补全 `sodium 0.9.4+mc26.4`；`fabric-api` 标注为 **[客户端 + 服务端]**；早期本地导入的 `demo-*.jar` 也自动补全 side/modId/version。
  - `library import`：分别导入带 `environment: client` / `server` / `*` 的三个 Fabric 测试模组与 `pack_format=104` 的测试资源包，输出/列表正确标注 **仅客户端 / 仅服务端 / 客户端 + 服务端**，资源包自动识别为资源包并记录哈希。
  - `profile import-library`（`fabric-26-4-1`，MC 26.4.1 + Fabric）：双端模组兼容导入并写入锁文件（`local.side = both`、`LockedModFile.side = both`）；仅服务端模组默认拒绝并提示“模组适用侧不匹配：该模组仅适用于服务端，客户端无需安装”，`--force` 后成功（锁文件记录 `side: server`）；资源包（`--kind resourcepack`，哈希前缀）兼容导入成功；验证后已从该 Profile 移除测试条目（现仅保留 sodium）。
  - 服务端：真实创建 Fabric 26.4.1 服务端 `lib-test-server` → `server import-library-mod` 导入仅服务端模组成功并复制 `server-only.jar` 到 `mods/`；尝试导入仅客户端模组被拒绝并给出适用侧原因；随后 `server delete --yes` 删除实例（资源库共享对象保留）。
- 本轮未改动用户真实数据目录；`.dev-data` 中新增的测试模组/资源包对象与 Profile 清理均为 gitignored 开发数据。

### 已知限制（0.5.0）

- Forge / NeoForge 模组（`mods.toml` / `neoforge.mods.toml`）没有标准模组级适用侧字段，默认仍为“未知”；只有 Modrinth 项目元数据（`client_side` / `server_side`）能为其提供侧信息（但 Modrinth 侧信息在本地文件本身中不可得，本地导入的 Forge/NeoForge jar 仍为未知）。Fabric 模组的侧信息来自 `fabric.mod.json`（本地/资源库均可识别）。
- 适用侧检查目前只用于**本地文件导入 / 从资源库导入**（Profile 与服务端）；通过 Modrinth/CurseForge 按项目名添加到服务端时仍只按 MC 版本与加载器解析，不会因 Modrinth `client_side=required` 自动阻止（服务端 UI/CLI 可在添加后看到侧徽标/后续细化）。
- 资源库侧信息懒补全需要读取旧的模组对象文件（首次 `library list`/打开选择器或检查时逐个读取）；损坏或无法读取的对象保持未知，不自动删除。
- 从资源库导入到 Profile/服务端创建的是 `source:'local'` 条目（按 sha1 固定），不会与服务端/其它来源的自动更新联动；更新文件需重新导入本地文件或再次从资源库导入（同一 modId 需先移除旧条目）。资源库选择器目前按最新入库时间列出全部对象，仅支持搜索，没有按侧/格式筛选或分页（对象多时列表较长）。
- 桌面端 E2E 未自动化原生文件对话框与实际点击“强制导入”流程（原生 `dialog.pickFile` 无法自动控制；核心逻辑由单测、CLI 真实验证与弹窗空态/按钮检查覆盖）；其余限制同 0.4.0（Forge/NeoForge 真实 GUI 启动待确认、服务端进程控制未实现等）。

## [0.4.0] - 2026-12-23

### 客户端加载器：Forge / NeoForge

- **Forge 支持**（`packages/core/src/loaders/forge.ts`、`loaders/installer.ts`）：从 `maven.minecraftforge.net` 读取 `maven-metadata.xml` 与 `promotions_slim.json`（推荐/latest 版本，缓存 30 分钟）。安装器 jar 通过 `.sha1` 校验后下载，并以 `--installClient <dir>` 运行；`versions/<mc>-forge-<ver>/<mc>-forge-<ver>.json` 被合并进生效版本 JSON（`mainClass net.minecraftforge.bootstrap.ForgeBootstrap`、`--launchTarget forge_client`），解析器会校验并入库安装器生成的依赖库（包括 URL 为空、由安装器本地生成的 `net.minecraftforge:forge:...:client` 分类器 jar）。
- **NeoForge 支持**（`packages/core/src/loaders/neoforge.ts`）：从 `maven.neoforged.net/releases` 读取版本列表（官方不可达时回退 BMCLAPI 镜像），实现 NeoForge 版本号→Minecraft 版本映射（`21.11.48 → 1.21.11`、`20.4.x → 1.20.4`、`26.4.1.5-beta → 26.4.1`，并按已知 MC 版本集合消歧）与稳定版优先排序。官方 Maven 不可达时自动生成“镜像改写安装器”（重写内嵌 `version.json`/`install_profile.json` 中的 neoforged Maven 地址为 `https://bmclapi2.bangbang93.com/maven/`，并把版本号中的 `+` 编码为 `%2B`），预下载依赖库到资源库后再复制到安装目录（带 429 限流退避），运行 `--installClient`（主类 `net.neoforged.fml.startup.Client`，带 `--fml.*` 参数）；生成的锁文件中的库 URL 还原为官方地址。
- **版本选择 UI / CLI**：桌面端新建配置与“游戏与加载器”编辑的加载器下拉新增 Forge / NeoForge，按所选 MC 版本异步加载可选加载器版本并标注推荐版本；CLI `profile create/update --loader forge|neoforge [--loader-version ...]`。新增 IPC `loaders.versions`（Fabric/Forge/NeoForge 通用）。
- 解析/启动校验扩展：启动前校验 Forge/NeoForge 加载器版本与 MC 兼容性（`LOADER_INCOMPATIBLE`）；版本 JSON 合并、库解析、natives、classpath 与 dry-run 启动命令均支持这两个加载器。

### 本地模组 / 资源包导入（版本检查 + 强制导入）

- **导入前检查**（`packages/core/src/importer/inspect.ts`、`versions.ts`、`importer/packFormats.ts` + 内置 479 条 `data/pack-formats.json`）：
  - Fabric：`fabric.mod.json`（`depends.minecraft` / `depends.fabricloader`，支持 `*`、`x`、比较符、多段 AND、`||`、`a - b`、`~`、`^` 等 npm-semver 风格范围）；
  - Quilt：`quilt.mod.json`（识别并提示本启动器仅支持 Fabric/Forge/NeoForge）；
  - Forge / NeoForge：`META-INF/mods.toml` 与 `META-INF/neoforge.mods.toml`（`[[mods]]` 的 modId/version/displayName，`[[dependencies.*]]` 的 mandatory/versionRange，Maven 范围语法 `[a,b)`、`[a,)`、多段逗号、无括号软约束；根据 `neoforge`/`forge` 依赖判断加载器家族，无法判断时按通用处理并提示）；旧版 `mcmod.info`（mcversion 精确比较）；
  - 资源包：`pack.mcmeta` 的 `pack_format`、`supported_formats`（数字 / `[min,max]` / `{min_inclusive,max_inclusive}`）、`min_format`/`max_format`；目标格式来自内置表 + 缓存（`meta/pack_formats.json`）+ 可选联网刷新（misode/mcmeta 数据集，经 jsDelivr）；
  - 无法识别的文件视为不兼容并说明原因；原版配置不能导入模组（资源包不受限）。
- **导入与强制导入**：兼容文件一键导入；不兼容时默认拒绝并列出原因，用户可在界面勾选确认后“强制导入”或 CLI 加 `--force`。文件本体保存到内容寻址资源库（`source: 'local'`，`pinnedVersionId = sha1`），Profile 需求记录 `local` 元数据（filename/sha1/sha512/size/format/modId/version/allowIncompatible/reasons）。强制导入的文件在启动日志与 UI 中明确警告“若游戏/加载器报错请移除或更换”，具体是否真的崩溃交由游戏/加载器判断。
- **桌面端 UI**：模组/资源包区块新增“从本地文件导入…”按钮（`dialog.pickFile`）与检查结果弹窗 `LocalImportDialog`（格式、modId/版本、MC/加载器约束、资源包格式、不兼容原因、强制导入复选框）；列表中展示“本地导入 / 强制导入（不兼容）”徽标与原因，本地条目隐藏远端版本覆盖。新增 IPC：`dialog.pickFile`、`profiles.inspectImport`、`profiles.importFile`。CLI：`lumen profile import <id> <文件> [--kind mod|resourcepack] [--force]`。

### 服务端：更多类型、删除实例、服务端模组

- **类型扩展**：在 Paper / Purpur / Vanilla 基础上新增 **Fabric / Forge / NeoForge** 服务端（`packages/core/src/server/{providers,serverManager}.ts`、`loaders/installer.ts`）：
  - Fabric：使用官方 `fabric-installer` CLI（`server -dir ... -mcversion ... -loader ... -downloadMinecraft`），生成 `fabric-server-launch.jar`、`server.jar`、`libraries/`；
  - Forge：`--installServer`，生成 `libraries/net/minecraftforge/forge/<mc>-<ver>/{win_args,unix_args}.txt`、`forge-<mc>-<ver>-shim.jar`；
  - NeoForge：`--installServer`（必要时使用镜像改写安装器 + 预下载依赖），生成 `libraries/net/neoforged/neoforge/<ver>/{win_args,unix_args}.txt`；
  - `server.json` 升级为 `formatVersion: 2`（`launch`、`loaderVersion`、`mods`、`lockedMods`；旧 v1 文件可读并自动补全默认值）；启动提示按类型生成（jar 型 `-jar <jar> nogui`，Forge/NeoForge 为 `@user_jvm_args.txt @libraries/.../win_args.txt|unix_args.txt nogui`）；继续严格分离 `<数据>/servers/<id>` 并生成 `eula=false` 模板，EULA 仍只能由用户显式确认后写 `eula=true`。
- **删除服务端实例**：`ServerManager.deleteServer(id, {confirmed:true})` 递归删除该服务端目录（含世界、配置、库、模组），**不删除资源库共享对象**；必须显式确认。桌面端服务端卡片新增“删除服务端…”按钮 + 二次确认弹窗（说明目录与不可撤销）；CLI `lumen server delete <id> --yes`（未带 `--yes` 给出可读错误与将删除的目录）。
- **服务端模组**：Fabric / Forge / NeoForge 服务端支持添加/移除模组（Modrinth、CurseForge 或本地导入，复用客户端需求解析：自动选匹配 MC 与加载器版本、必需依赖、通道）：
  - `ServerManager.addServerMod / removeServerMod / installServerMods / inspectServerMod / importServerMod`；模组下载并校验后写入资源库，再复制到 `<serverDir>/mods/<filename>`；移除时重新解析依赖并只清理之前由启动器物化的过期文件（不删除用户手动放入的其它 jar）；本地导入同样做版本/加载器检查并支持 `force`（记录 `allowIncompatible` 与原因）。
  - Paper / Purpur / Vanilla 添加模组时返回可读错误 `SERVER_NO_MODS`（提示使用插件或改用模组型服务端）。
  - 桌面端服务端卡片新增“服务端模组”区域：需求与已安装文件列表、依赖子行、移除按钮、Modrinth/CurseForge 输入添加（来源/通道/进度条）、本地模组导入弹窗；新增 IPC `servers.delete/addMod/removeMod/inspectMod/importMod/installMods`。
  - CLI：`server versions/builds/create` 支持全部六种类型（自动/指定加载器版本）；`server mods <id>`、`server add-mod <id> <项目名> [--source --channel]`、`server import-mod <id> <文件> [--force]`、`server remove-mod <id> <序号|项目名>`、`server delete <id> --yes`。

### 修复与基础设施

- 修复加载器生成库只登记元数据、未写入 CAS 导致 Forge 客户端安装后校验报“依赖库在资源库中缺失”的问题（改为统一 `addBuffer` 入库）。
- 修正 BMCLAPI Maven 镜像映射：`maven.neoforged.net/releases/...` → `https://bmclapi2.bangbang93.com/maven/...`（去掉 `releases` 段）；Fabric `maven.fabricmc.net` 映射不变。
- FabricService 新增 `listGameVersions()`（服务端 Fabric 版本列表）与 `installerInfo()`（官方安装器最新版本 + SHA1）；新增 `versions.ts`（版本号比较、semver / Maven 范围判定）。
- Profile 解析器新增公开 `resolveModRequirements()` 供服务端模组复用。
- 资源库对象类型新增 `loader_installer` / `loader_library`（详见 `library/resourceLibrary.ts`）。
- 版本号升至 **0.4.0**（根与各 package.json、CLI、桌面端、默认 launcherVersion、User-Agent）。
- 文档：`docs/PITFALLS.md` 新增第 19–24 条；`docs/AGENTS.md`、`docs/HANDOFF.md` 更新；新增 `archive/README.md`。

### 验证记录

- `pnpm typecheck` 通过；`pnpm test`：**12 个测试文件 / 128 个测试全部通过**（新增 `packages/core/test/importers.test.ts` 18 个用例：semver/Maven 范围、NeoForge 版本映射与排序、Fabric/Forge/NeoForge/Quilt/旧 mcmod.info 模组检查、资源包格式检查、内置格式表、ServerManager v1 兼容/删除确认/CAS 保留/`SERVER_NO_MODS`/本地模组导入-拒绝-强制-移除清理-重复添加）；原 110 个测试全部保持通过。
- `pnpm build`（CLI + 桌面端）通过；桌面端 `pnpm e2e`（全新临时数据目录）全部通过并生成截图。
- **真实端到端验证（`--data-dir .dev-data`，不触碰用户真实数据目录）**：
  - `server create --type fabric --mc 26.4.1`：真实运行 Fabric Installer 2.0.1 生成 `fabric-server-launch.jar`（Loader 0.20.1）；`server add-mod fabric-api` 成功下载并物化 `fabric-api-0.170.1+26.4.1.jar`；`server import-mod` 兼容 Fabric 模组成功、不兼容模组默认拒绝、`--force` 强制导入并记录原因；`server remove-mod` 清理文件；`server accept-eula` 输出正确启动提示；`server delete --yes` 删除目录且资源库对象保留（`library stats` 仍显示共享对象）。
  - `server create --type forge --mc 1.21.11`：Forge 61.2.6 服务端安装成功（生成 win/unix args 与 shim jar）；`server delete --yes` 成功。
  - `server create --type neoforge --mc 26.4.1`：镜像改写安装器 + 预下载 + 退避重试后 NeoForge 26.4.1.5-beta 服务端安装成功（生成 `libraries/net/neoforged/neoforge/26.4.1.5-beta/{win,unix}_args.txt`），`accept-eula` 启动提示正确，`server delete --yes` 成功。
  - 客户端 Profile：`profile create --loader neoforge --mc 26.4.1 --loader-version 26.4.1.5-beta` 解析成功（`neoforge-26.4.1.5-beta` / `net.neoforged.fml.startup.Client`），`profile install` 完成（5508 文件），`--dry-run` 命令含 `--fml.neoForgeVersion 26.4.1.5-beta --fml.mcVersion 26.4.1`；`profile create --loader forge --mc 1.21.11 --loader-version 61.2.6` 解析成功（`1.21.11-forge-61.2.6` / `net.minecraftforge.bootstrap.ForgeBootstrap`），`profile install` 完成（4709 文件），`--dry-run` 命令含 `--launchTarget forge_client`。
  - `profile import` 兼容 Fabric 模组成功入锁；不兼容文件默认拒绝；`--force` 后 dry-run 日志输出强制导入警告；验证后已从 `.dev-data` 的 Fabric 测试 Profile 中移除本地测试模组。

### 已知限制（0.4.0）

- Forge / NeoForge 客户端本轮完成了真实安装器安装、解析、安装到实例与 `--dry-run` 命令验证；**尚未在本轮用这两个加载器真实启动到主菜单**（Fabric 26.4.1 真实启动在之前版本已验证）；若遇到具体启动问题请附 `<数据目录>/logs/launcher.log`。
- 服务端仍不提供进程启动/控制（只生成目录、模板、启动提示与模组）；服务端模组不实现 `shared` 硬链接策略（默认真实复制）；Paper/Purpur 的插件管理未实现。
- NeoForge 官方 Maven 在本机网络不可达，依赖 BMCLAPI 镜像；BMCLAPI 同 IP 有短时请求限流（约 10 次/分钟）且偶发 302 到不可用镜像，首次安装 NeoForge 可能需要数分钟等待退避重试；镜像是否为最新版本取决于 BMCLAPI 同步。
- 26.4.1 的 NeoForge 目前仅有 beta 版本（`26.4.1.x-beta`），默认选择最新（预发布）。
- CurseForge 服务端/客户端模组仍需用户自己的 `x-api-key`，本轮未用真实 key 联调；Quilt 模组只识别并提示不支持，没有 Quilt 加载器。
- macOS / Linux 仍无实机验证；复制策略每 Profile 约数百 MB 磁盘占用；打包安装程序未实现。

## [0.3.3] - 2026-12-22

### 文档补充（发布准备）

- `README.md` 改为英文，明确本项目是个人、非商业、学习用途的 Minecraft Java 版启动器，列出所用 Microsoft / Xbox Live / Minecraft Services API 及用途、数据与隐私处理方式、构建方法与限制；新增英文审核说明 `docs/APP_REVIEW.md`（项目性质、所需 API 与原因、凭据处理、代码位置索引、当前状态）。
- 将当前仓库推送至 GitHub 公开仓库 `https://github.com/ChanganLu/Lumen-Launcher`（默认分支 `main`），用作 Mojang AppID 审批表单的“Associated website or domain”。
- 清理 `docs/HANDOFF.md` 中的个人玩家名/UUID 等标识符。

## [0.3.1] - 2026-12-22

### 修复与改进

- **正版登录诊断增强**
  - `login_with_xbox` 返回 HTTP 403 `Invalid app registration` 时不再给出误导性的“请确认该账户拥有 Minecraft Java 版”，而是抛出专门的 `MC_APP_NOT_ALLOWLISTED` 错误：说明微软登录与 Xbox/XSTS 已成功、该 Client ID 不在 Mojang 的 Minecraft Services 白名单内（新 Azure 应用默认如此，与 Entra 配置无关），并引导通过 `https://aka.ms/AppRegInfo` 提交应用审批、获批后用同一 Client ID 重试，期间可用离线账号。
  - 桌面端新增文件日志 `<数据目录>/logs/launcher.log`（简单轮转，≤2MB）；登录流程逐阶段记录（设备码获取/轮询次数、XBL、XSTS、login_with_xbox、entitlements、profile 的 HTTP 状态与错误体，**不记录任何令牌**）。`MicrosoftOAuthClient` / `MinecraftAuthChain` 支持注入 `Logger`。
  - `docs/MSA_LOGIN.md` 新增“HTTP 403 Invalid app registration（Client ID 白名单）”专节与常见错误表条目；`docs/PITFALLS.md` 新增第 18 条记录真实排障过程。
- **验证**：真实复现并定位——设备码 → Xbox Live → XSTS 均成功，`POST /authentication/login_with_xbox` 返回 403 `Invalid app registration`；HMCL 可登录是因其使用的 Client ID 已获 Mojang 白名单批准。测试 110 个全部通过（`auth.test.ts` 新增 403 白名单错误映射用例）。

### 已知限制（不变）

- 使用自建 Client ID 完成真实正版登录的前提是该 Client ID 通过 Mojang 的 Minecraft Services 白名单审批（见 `docs/MSA_LOGIN.md`）。

## [0.3.0] - 2026-12-21

### 新增能力

- **正版账号登录（Microsoft 设备码流程）**
  - `@lumen/core/src/auth/`：`MicrosoftOAuthClient`（OAuth 2.0 设备码：`devicecode` + 轮询 `token`，处理 `authorization_pending` / `slow_down` / `expired_token` / `authorization_declined`；`refresh_token` 续期并轮换）；`MinecraftAuthChain`（Xbox Live `user/authenticate` → XSTS `xsts/authorize` → `authentication/login_with_xbox` → `entitlements/mcstore` → `minecraft/profile`，解析玩家名/UUID/XUID/皮肤，XErr 错误码映射为中文可读说明与建议）；`AccountStore`（`accounts.json`，保存玩家名、UUID、XUID、皮肤地址、时间与密文令牌，文件权限尽量 0600）；`AuthService`（设备码登录编排、期望账号校验 `expected.name/uuid`、多账号活跃切换、按需自动刷新、启动凭据解析）。
  - 启动：`config.account.type` 支持 `offline | microsoft`；正版模式使用 `userType=msa`、真实 `--accessToken`、`--uuid`、`--xuid`、`--username`，令牌临近过期（30 分钟）自动续期，被撤销时提示重新登录；**启动日志与 `--dry-run` 输出会把 `--accessToken` 脱敏为 `***`**。
  - Microsoft 应用 Client ID：第三方启动器必须使用自己注册的 Azure 公共客户端应用（不内置、不复用他人 ID）。支持在设置中填写 `auth.msClientId` 或环境变量 `LUMEN_MS_CLIENT_ID`；未配置/无效（AADSTS700016/700038）时给出可读错误与注册指引（新增 `docs/MSA_LOGIN.md`）。
  - 桌面端「设置 → 账号」：离线账号 / Microsoft 正版账号切换；Client ID 输入与折叠式注册步骤；账号列表（玩家名、UUID、XUID、活跃/当前启动徽标、令牌到期时间）支持设为活跃、刷新凭据、移除；「使用 Microsoft 登录」弹出设备码对话框（大号设备码、复制、打开微软登录页、自动轮询、取消/重试、错误展示）。
  - CLI：`lumen account list|status|login|use|refresh|remove`（`account login --client-id --expected-name --expected-uuid --no-switch`），`config set ms-client-id|account-type`。
- **可修改文件 / 资源目录**
  - **数据目录**：桌面端「设置 → 目录与下载 → 更改目录…」可选择新目录、迁移全部现有数据（config/accounts/profiles/library/instances/meta/servers）或仅切换并初始化空配置；切换后界面自动重新加载，指针保存在 Electron userData 下的 `launcher-location.json`，下次启动自动沿用；禁止选择当前数据目录的上级/子目录；游戏运行时拒绝切换。
  - **资源库目录**：`config.libraryDir`（默认 `<数据目录>/library`）；`LauncherContext.switchLibraryDir({newDir, migrate})` 支持迁移现有 library（对象/索引/使用计数）并切换根目录，或恢复默认；旧目录文件不删除；CLI `config set library-dir`（不自动迁移）与桌面端目录设置卡片/迁移确认弹窗。
  - **每个配置的实例（游戏）目录**：`Profile.instanceDir`（可选，默认 `<数据目录>/instances/<id>`）；配置页「游戏与加载器 → 实例目录」显示当前路径并提供“更改目录 / 恢复默认”，更改后下次启动/校验在新目录从资源库重新物化（非结构性修改，锁文件保持有效）；CLI `profile update <id> --instance-dir <目录> | --reset-instance-dir`。
  - `copyDirectory()`（`fsutil.ts`）：递归复制、跳过规则、进度回调、取消信号、符号链接重建/回退、禁止复制到自身子目录。
- **颜色主题**
  - `config.appearance = { theme: 'dark' | 'light' | 'system', accent: 'emerald' | 'blue' | 'violet' | 'amber' | 'rose' }`；桌面端「设置 → 外观主题」三张主题预览卡片（深色/浅色/跟随系统）+ 5 个强调色色板，点击立即生效并写入 config.json；“跟随系统”随 `prefers-color-scheme` 实时切换。
  - 样式表全面 CSS 变量化（表面、输入框、滚动条、语义徽标、提示条、toast 等），使用 `color-mix()` 派生强调色透明度；提供浅色主题覆盖与基于强调色的主要按钮、选中态、进度条、品牌标识、开关；语义色（release/匹配/警告/错误等）保持固定含义。CLI `config set theme|accent`。

### 验证记录

- 测试：`pnpm test` **11 个文件 109 个测试全部通过**（新增 `auth.test.ts`、`fsutil.test.ts`，集成测试新增步骤 12–14）。
  - `auth.test.ts`：本地 mock Microsoft/Xbox/Minecraft 服务，覆盖设备码范围与请求格式、pending/slow_down/expired/declined、XSTS XErr(2148916238) 与未拥有游戏、期望账号匹配/不匹配、AbortSignal 取消、XBL/XSTS/identityToken 请求体校验、令牌保存（`plain:` 密文）、24h 内复用、临近过期自动刷新与 refresh token 轮换、被撤销时 `MSA_RELOGIN_REQUIRED`、离线模式、多账号切换/移除、损坏账号文件、命令行脱敏。
  - `integration.test.ts`：自定义实例目录物化 14 个文件并恢复默认；资源库目录子目录拒绝、迁移切换与切回默认；正版设备码登录 → `accounts.json` → dry-run 启动参数为真实令牌/UUID/玩家名且日志中不出现令牌。
- **真实端点探测**：以无效 Client ID 访问 `login.microsoftonline.com/consumers/oauth2/v2.0/devicecode`，确认 `AADSTS700016`（未注册 GUID）与 `AADSTS700038`（格式无效）均被映射为“Microsoft 应用 Client ID 无效或未启用公共客户端”并附建议；旧 Xbox Live ID `00000000402b5328` 在该端点同样不可用（需自建 Azure 应用）。
- 桌面端 E2E：主题切到浅色+星蓝后验证 `data-theme/data-accent` 与 config.json 并截图（随后还原）；账号切到 Microsoft 模式且未配置 Client ID 时提示可读错误并截图；通过同一 IPC 验证资源库目录迁移/恢复默认、数据目录迁移（14 个文件 + `launcher-location.json` 指针）与界面重载后新数据目录生效；真实数据巡检额外输出深色/浅色两套主题截图。
- 原有真实游戏启动链路（MC 26.4.1 + Fabric + Sodium 主菜单）保持可用（离线账号）。

### 已知限制

- **真实微软账号的端到端登录需要用户自行注册 Azure 公共客户端应用并提供 Client ID**（免费，约 2 分钟，步骤见 `docs/MSA_LOGIN.md`）。自动化测试以本地 mock 服务器验证了从设备码到启动参数的完整链路；真实端点目前验证到设备码错误路径，最终在浏览器输入设备码并同意授权需要用户本人操作（启动器不会、也不应接触你的 Microsoft 密码/手机号）。
- `accounts.json` 默认以 `plain:` 前缀保存 refresh token 与 Minecraft 访问令牌（文件权限尽量 0600），尚未接入 Windows DPAPI / 系统密钥库；请勿分享数据目录。
- 桌面端原生“选择文件夹”对话框无法被 Playwright 自动化，E2E 通过同一 IPC 验证迁移/切换逻辑，界面按钮与真实对话框仅人工路径覆盖。
- 主题样式使用 CSS `color-mix()`（Electron 45 / Chromium 支持）；浅色主题下控制台与 JSON 查看器保持深色以便阅读日志。
- 数据目录切换时不检查磁盘剩余空间；迁移采用“复制后切换”，原目录不删除（需用户自行清理）。

### 实验性开关状态

- 未变化：`experimentalSharedStorage = false`（默认关闭）。本轮未改动共享存储门控逻辑；更改资源库目录后若开启硬链接共享，跨分区的实例会在下一次启动校验时按回退规则重新物化。

## [0.2.0] - 2026-12-21

### 新增能力

- **内核 `@lumen/core`（跨平台纯 Node/TS）**
  - 内容寻址资源库：`library/objects/<前两位>/<哈希>` + `index.json`（kind/name/source/size/verified）+ `usage.json`（仅展示用引用计数）。`rebuildIndex()` 重扫磁盘修复索引与展示计数，**不删除任何对象**。
  - 下载器：流式下载 + SHA1/SHA256/SHA512/MD5 校验（无哈希拒绝下载）、临时文件（随机后缀）+ 原子重命名、按次重试、官方源 ↔ BMCLAPI 自动回退；事件/回调进度（文件数 + 字节数）。
  - 镜像：官方源（默认，写入 `config.json` 并在 UI 显示）与 BMCLAPI 可切换；覆盖 piston-meta / piston-data / libraries / assets / Fabric Meta / Fabric Maven。
  - Mojang：版本清单与版本 JSON（SHA1 校验、缓存、离线回退）、资产索引与 5404 个资源对象解析、rules（os/arch/version/features）、旧版 `natives` 映射与 `${arch}` 分类器、现代（1.19+）分类器 natives 库直接进入 classpath、Log4j 配置。
  - 加载器：Fabric Meta（加载器列表、profile JSON、与 MC 版本兼容性校验、Maven 校验侧车补全 fabric-loader 哈希）；原版。Forge/NeoForge 仅保留类型与可读错误。
  - 模组与资源包：Modrinth（搜索、版本列表、必需依赖递归解析、`release/beta/alpha` 通道；自动选择匹配 MC+加载器的最新 release 版本，无 release 时给出可读错误与“展开手动覆盖”建议）；CurseForge 客户端（强制 `x-api-key`，缺失时拒绝并提示到设置中配置；处理作者禁止分发时的可读错误）。
  - Profile 锁文件：`profiles/<id>.json`（人类可读 JSON），记录加载器版本、JVM 参数、模组声明（只指定名字/手动固定版本/通道）、生效版本与库清单、实际选中的模组版本/文件/哈希。`lockMatchesProfile()` 检测声明漂移并在启动前自动重新解析。
  - 安装器：分阶段进度（game/libraries/assets/mods/materialize）、期望文件清单、实例模组/资源包过期文件清理、校验缓存（stat 命中不重复哈希）；启动前轻量校验（存在性、大小、哈希、物化形态）与自动补全（含损坏的资源库对象重新下载、多余模组文件移除）。
  - 物化策略：`copy`（默认）与 `shared`（硬链接/符号链接，实验性开关门控）；硬链接跨卷或无权限时自动回退符号链接，反之亦然；从共享切回复制时通过 inode 比较识别并替换为真实副本。
  - Java：探测（PATH / `JAVA_HOME` / 常见安装目录 / 已下载运行时）、按游戏版本要求选择（精确匹配优先，较新版本降级允许并警告）、Mojang Java 运行时自动下载（`java-runtime-epsilon` 25、`java-runtime-delta` 21 等，逐文件 SHA1 校验，CLI 可用 `lumen java provision <component> [major]`）。
  - 启动：合并加载器 profile → 校验兼容性 → 校验/补全实例 → 选择 Java → 规划 natives 目录（识别 `${natives_directory}/java|lwjgl|jna|netty` 子目录；旧版 natives zip 解压并防路径穿越）→ 构建 JVM/游戏参数（占位符、rules/features、自定义分辨率、额外 JVM 参数、日志配置）→ 启动进程并同步日志到 `logs/lumen-launch-*.log`。
  - 服务端：Paper（PaperMC **Fill v3** API，SHA256 校验）、Purpur（MD5 校验）、Vanilla（Mojang 服务端，SHA1）；实例目录 `servers/<id>/` 与客户端实例严格分离；生成 `server.properties` 与 `eula.txt` 模板；`eula=true` 只能由显式确认写入。
- **CLI `@lumen/cli`**：`versions/config/profile(create/show/update/add-mod/remove-mod/resolve/install/launch)/library(stats/rebuild-index)/java(list/provision)/server(versions/builds/create/list/accept-eula)/info`，带进度行与人类可读错误/建议。
- **桌面端 `@lumen/desktop`（Electron + React + Vite，Windows 优先）**：配置（新建/编辑/删除、游戏版本与加载器、模组/资源包搜索与按项目名添加、显示自动选中的具体版本号并可展开手动覆盖、锁文件摘要与完整 JSON、安装/校验/启动/停止、实时进度与启动日志）、服务端（创建、哈希校验下载、EULA 显式确认弹窗）、资源库（统计、按类型/引用过滤、`重建索引`）、设置（下载源默认值可见、CurseForge Key、实验性共享存储两步确认与风险文案、共享方式、Java 检测与自动下载开关、账号、并发数、数据目录）。
- **最小示例**：`scripts/minimal-example.mjs`（`pnpm example:minimal`）与 `docs/AGENTS.md`、`docs/PITFALLS.md`。
- **测试**：`packages/core/test` 9 个文件 83 个测试（含本地 HTTP 路由模拟完整 Mojang+Fabric+Modrinth 生态的端到端集成测试）；桌面端 Playwright Electron 冒烟/视觉测试。

### 验证记录

- MC 26.4.1 + Fabric 0.20.1 + Sodium 0.9.4（release，依赖 fabric-api 自动解析）：真实下载 5490 个文件（资源索引 36：5404 个资源对象，约 463 MB）、物化 5490 个文件、启动进入主菜单（日志确认 `Loading Minecraft 26.4.1 with Fabric Loader 0.20.1`、`Backend library: LWJGL version 3.4.3-snapshot`、`OpenAL initialized`、`Sound engine started`、标题界面纹理图集创建；窗口截图为 “Minecraft* 26.4.1” 主菜单），关闭后进程 `code=0` 正常退出。
- 实验性共享存储：单元与集成测试覆盖开关门控、硬链接物化、切换与恢复；桌面 E2E 覆盖两步确认开启/确认关闭。

### 已知限制

- **Forge / NeoForge**：未实现安装与启动（仅保留类型、可读错误与 UI 提示）；服务端未实现 Fabric/Forge 服务端。
- **CurseForge**：客户端与解析逻辑已实现并通过模拟测试，但需要用户自备 `x-api-key`；未在真实 Key 下做端到端验证；作者禁止第三方分发的文件不会绕过限制。
- **正版登录**：当前仅离线账号（离线 UUID 规则与 Java 一致）；Microsoft OAuth 未实现。离线账号下 Realms / 皮肤等在线功能会报 401（单机与主菜单不受影响）。
- **Java 自动下载**：已通过 `lumen java provision java-runtime-delta 21` 在真实环境下载并运行 Java 21 运行时（402 个文件、95.8 MB、逐文件 SHA1 校验，`java -version` 输出 OpenJDK 21.0.13.1）；启动流程中的“缺少兼容 Java → 自动下载”分支因本机 PATH 已有 Java 25（`java-runtime-epsilon`）而未被实际触发，该分支的选择/下载逻辑由内核逻辑与 CLI 共用同一实现。
- **macOS / Linux**：内核已按平台分支（路径分隔符、可执行文件、运行时平台键、规则 os 名、数据目录），但未在 macOS/Linux 实机验证；macOS 现代版本同时列出 `natives-macos` 与 `natives-macos-arm64`（规则均为 `osx`），按 HMCL 做法全部进入 classpath 由 LWJGL 自选，需实机确认。
- **资源包/光影**：仅 Modrinth/CurseForge 的 `resourcepack` 项目；“光影（shader）”需 Iris 等加载器配合，本版本按普通资源包/模组处理。
- **依赖解析**：Modrinth `required` 依赖递归解析；`optional/embedded/incompatible` 与版本约束（如 version_id 范围）不参与求解；CurseForge 仅有 `RequiredDependency`。
- **UI**：不提供实例目录删除；删除配置只删锁文件，实例与资源库对象保留；共享存储开启后实例间的真实冲突未做运行时锁。
- 版本 JSON 合并去重按 `group:artifact:classifier` 保留后者（加载器覆盖原版）；OptiFine、LiteLoader、旧 Forge 的兼容修补未实现。

### 实验性开关状态

- `experimentalSharedStorage = false`（默认关闭，写入 `config.json` 并显示在界面与 `lumen config` 输出）。关闭时无论配置如何选择均强制“复制”。开启需在设置中完成两步确认（风险列表 + 勾选确认），开启后侧栏显示“实验性 · 共享存储已开启”，实例的存储策略可选“共享只读对象（硬链接/符号链接）”，并持续展示风险提示；关闭后所有配置回到复制策略，启动前校验会把共享链接恢复为真实副本。

## [0.1.0] - 2026-12-21

- 内核首批模块与 83 个单元/集成测试：资源库、下载校验与镜像回退、Mojang/Fabric/Modrinth/CurseForge 客户端、Profile 锁文件解析、物化策略、安装/校验/修复、启动命令构建、服务端与 EULA。
