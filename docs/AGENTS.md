# AGENTS.md —— 构建、目录、测试与输出约定

本文件写给后续接手项目的开发者 / AI 代理，说明如何构建、测试、运行以及代码与目录约定。

## 环境要求

- Node.js >= 20（本机开发使用 v24），pnpm 12（`pnpm --version`）。
- Windows 10+（优先支持）；内核 `@lumen/core` 不依赖任何平台专有 API，只使用 `node:` 内置模块与 `fflate`，macOS / Linux 下同一套代码可运行（见“跨平台说明”）。
- 桌面端为 Electron 45。Electron 二进制默认从 GitHub 下载，本仓库 `.npmrc` 已配置 `electron_mirror=https://npmmirror.com/mirrors/electron/`。若 `pnpm install` 后 `packages/desktop/node_modules/electron/dist` 不存在，可手动执行：
  `cd packages/desktop/node_modules/electron && ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node install.js`
- pnpm 12 已忽略 `package.json` 的 `pnpm.onlyBuiltDependencies`，构建脚本白名单位于 `pnpm-workspace.yaml` 的 `allowBuilds`（当前为 `esbuild`、`electron`、`electron-winstaller`）。

## 常用命令

| 目的 | 命令 |
| --- | --- |
| 安装依赖 | `pnpm install` |
| 全量类型检查 | `pnpm typecheck`（`tsc --noEmit -p tsconfig.json`） |
| 单元 / 集成测试 | `pnpm test`（`vitest run`，位于 `packages/core`，当前 17 个测试文件 / 165 个测试） |
| 构建全部产物 | `pnpm build`（= `build:cli` + `build:desktop`） |
| 构建 CLI | `pnpm build:cli` → `packages/cli/dist/cli.mjs` |
| 构建桌面端 | `pnpm build:desktop` → `packages/desktop/out/{main.cjs,preload.cjs,renderer/}` |
| 启动桌面端 | `pnpm start`（前置 `pnpm build:desktop`） |
| 打包 Windows 便携 EXE | `pnpm dist`（= `pnpm --filter @lumen/desktop dist`，输出 `packages/desktop/dist-win/Lumen-Launcher-1.0.0-portable.exe` 与 `dist-win/win-unpacked/`，已 gitignore）；`pnpm dist:dir` 仅生成 `win-unpacked` 目录。使用 `scripts/dist.mjs`：本机 Electron 二进制作 `electronDist`、默认 `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`（见 PITFALLS #40） |
| 桌面端 E2E（Playwright 驱动 Electron） | `pnpm e2e`（全新临时目录：通过 `LUMEN_USER_DATA_DIR` 隔离 Electron userData 与初始数据目录，默认英文界面，覆盖游戏配置/模组/主题/中英文切换与重载持久化/账号/共享存储/资源库与数据目录迁移）；`LUMEN_E2E_DATA_DIR=<dir> pnpm e2e` 复用数据目录（`LUMEN_DATA_DIR`）做深色/浅色主题视觉巡检；截图输出到 `packages/desktop/e2e/artifacts/`（已 gitignore） |
| CLI | `pnpm lumen -- <命令>`，或 `node packages/cli/dist/cli.mjs [--data-dir <dir>] <命令>`；`lumen --help` 查看全部命令；正版账号：`lumen config set ms-client-id <ID>` 后 `lumen account login [--expected-name N --expected-uuid U]`，`lumen account list|status|use|refresh|remove`（详见 `docs/MSA_LOGIN.md`）；服务端 `server start/import-profile/config`；世界 `world scan/list/import-profile/import-server/remove/backup/backups/restore/restore-server/delete-backup/set-seed`（`backup --seed`、`set-seed <ID> --clear`） |
| 最小示例 | `pnpm example:minimal`（见下） |

### 最小示例（指定 MC 版本 + 加载器创建 Profile，自动下载并启动到主菜单）

```bash
pnpm build
pnpm example:minimal --mc 26.4.1 --mod sodium --data-dir .example-data
# 等价的手动 CLI 步骤：
node packages/cli/dist/cli.mjs --data-dir .example-data profile create --name "Fabric 26.4.1" --mc 26.4.1 --loader fabric --id fabric-26-4-1
node packages/cli/dist/cli.mjs --data-dir .example-data profile add-mod fabric-26-4-1 sodium
node packages/cli/dist/cli.mjs --data-dir .example-data profile install fabric-26-4-1
node packages/cli/dist/cli.mjs --data-dir .example-data profile launch fabric-26-4-1
```

本机已实际验证：MC 26.4.1 + Fabric 0.20.1 + Sodium 0.9.4（release）下载 5490 个文件（约 600 MB）并启动到主菜单（详见 `docs/HANDOFF.md`）。首次需要 Java 25：本机 PATH 中的 Java 25（HMCL 下载的 Mojang `java-runtime-epsilon`）被自动选中；其他机器上若找不到兼容 Java 且 `java.autoDownloadRuntime=true`，会按 Mojang 运行时清单自动下载对应组件。

## 目录结构

```
packages/
  core/                     @lumen/core —— 纯 Node/TS 内核（无 Electron 依赖，可跨平台）
    src/
      errors.ts             LauncherError（message + suggestion）与 UserFacingError
      platform.ts           OS/架构探测、安全路径拼接
      config/config.ts      LauncherConfig 默认值、读写、defaultDataDir()（含 language: en|zh 默认 en、account.type、auth.msClientId、libraryDir、appearance.theme/accent）
      fsutil.ts             copyDirectory / isSubPath（数据目录、资源库迁移用）
      auth/accountStore.ts  accounts.json 账号存储（列表/活跃账号，令牌以 SecretCipher 加密，默认 plain: 前缀）
      auth/microsoft.ts     Microsoft OAuth 2.0 设备码客户端（devicecode / 轮询 / refresh，AADSTS 错误映射）
      auth/minecraftAuth.ts Xbox Live → XSTS → login_with_xbox → entitlements → profile（XErr 中文映射、UUID 格式化）
      auth/authService.ts   AuthService：设备码登录编排、期望账号校验、刷新续期、多账号、启动凭据解析
      auth/offline.ts       offlineUuid / normalizeUuid
      net/mirror.ts         下载源（official / bmclapi）与 URL 改写、候选顺序
      net/http.ts           HttpClient：GET（重试/镜像回退/超时）与 requestRaw GET/POST（OAuth/Xbox/MC 服务用，不重试、返回状态码与响应体）
      net/downloader.ts     Downloader：流式下载、SHA1/256/512/MD5 校验、原子落盘、并发进度
      versions.ts           版本号比较、npm-semver 范围（Fabric 依赖）与 Maven 范围（Forge/NeoForge 依赖）判定
      importer/inspect.ts   本地/资源库模组与资源包导入检查（fabric.mod.json / quilt.mod.json / mods.toml / neoforge.mods.toml / mcmod.info / pack.mcmeta；适用侧 side、inspectImportMetadata 元数据模式、pickLibraryFileName）
      importer/packFormats.ts + importer/data/pack-formats.json   内置 MC→资源包格式表（479 条）+ 缓存 meta/pack_formats.json + jsDelivr 刷新
      library/resourceLibrary.ts  内容寻址资源库（objects/<前两位>/<哈希>、index.json、usage.json、rebuildIndex；对象类型含 loader_installer / loader_library；模组元数据 side/modId/version/format，registerObject 仅覆盖已定义字段）
      library/usage.ts      引用计数扫描（仅展示）
      library/materialize.ts      物化策略：CopyStrategy / SharedStrategy（硬链接/符号链接，实验性开关门控）
      library/installer.ts  期望文件清单、分阶段下载入库、物化、轻量校验（stat 缓存+按需哈希）、修复
      library/worlds.ts     WorldStore（<libraryRoot>/worlds.json）世界路径引用记录（含 seed、manualSeed 手动种子、setManualSeed）、WorldBackupStore（<libraryRoot>/world-backups/<id>/world + index.json 实际备份副本与种子/seedManual/体积/文件数/强制备份标记）、normalizeManualSeed、WorldView/导入结果类型、文件夹名清洗、level.dat 检测
      library/worldNbt.ts   level.dat NBT（gzip/原始）解析：Data.Seed / Data.WorldGenSettings.seed（BigInt→字符串）、LevelName、Version.Name；失败返回 seed:null
      mojang/*              版本清单、版本 JSON、rules、libraries 解析、资源索引、Java 运行时、MojangService
      loaders/fabric.ts     Fabric Meta：加载器列表、游戏版本列表、profile JSON、Maven 校验侧车补全、兼容性校验、fabric-installer 信息
      loaders/forge.ts      Forge：maven-metadata / promotions（推荐/latest）、安装器信息与 .sha1
      loaders/neoforge.ts   NeoForge：maven-metadata（官方不可达回退 BMCLAPI）、版本→MC 映射、稳定版优先排序、安装器信息
      loaders/installer.ts  LoaderInstallerService：Forge/NeoForge 客户端安装（--installClient，NeoForge 镜像改写安装器 + 预下载 CAS + 429 退避）、Fabric/Forge/NeoForge 服务端安装（fabric-installer CLI、--installServer）
      modrinth/*            Modrinth API 与版本选择（channel：release/beta/alpha）
      curseforge/client.ts  CurseForge API（必须 x-api-key）
      profile/schema.ts     Profile / Lockfile 结构与校验
      profile/profileStore.ts     profiles/<id>.json 读写（原子写、人类可读）
      profile/resolver.ts   解析器：版本/加载器/库/模组及必需依赖 → 锁文件
      launch/arguments.ts   参数规则展开与占位符替换
      launch/natives.ts     natives 目录规划与旧版 zip 解压（防路径穿越）
      launch/javaSelect.ts  Java 探测、选择与自动下载
      launch/launcher.ts    GameLauncher：解析→校验→补全→解析账号（离线/正版，经 resolveAuth 注入）→选择 Java→构建命令→spawn；日志命令经 redactCommand 脱敏
      server/*              服务端：providers（Paper Fill v3 / Purpur / Vanilla）、ServerManager（Fabric/Forge/NeoForge 安装、自动端口分配、常用配置读取/保存、删除需确认不动 CAS、模组、server.json v2）、ports.ts（server-port 解析/写入/端口探测与自动分配）、serverConfig.ts（server.properties 常用字段与 Java 内存配置解析/校验/写回）、serverRunner.ts（按保存内存配置启动、日志/就绪检测/stdin stop 优雅停止/强制结束/退出清理）
      context.ts            LauncherContext：聚合全部服务并提供高层操作
    test/                   vitest 单测与本地 HTTP 路由的端到端集成测试（全部离线可跑）
  cli/                      @lumen/cli —— 命令行入口（esbuild 打包为单文件 dist/cli.mjs）
  desktop/                  @lumen/desktop —— Electron 桌面端（Windows 优先）
    src/main/main.ts        主进程：窗口、IPC（lumen:invoke）、事件推送（lumen:event）
    src/preload/preload.ts  contextBridge 暴露 window.lumen（invoke + onEvent）
    src/shared/api.ts       IPC 方法与事件类型
    src/shared/i18nText.ts + i18n-en.json  中→英界面翻译器（translateUiText：精确 + 最长优先片段匹配 + 全角标点归一化；约 1050 条词条，中文源文本即键）
    src/renderer/i18n.ts    渲染层 DOM 翻译（initI18n/setUiLanguage；MutationObserver 翻译文本与 placeholder/title/aria-label/alt，中文模式恢复原文，可反复切换）
    src/renderer/           React 19 + Vite 渲染进程（游戏配置 / 服务端 / 资源库 / 设置四页；LocalImportDialog；LibraryPickerDialog；ImportProfileServerDialog；ServerConfigDialog 服务器常用配置弹窗；WorldsSection 导出 WorldsPanel；LanguageCard 语言切换；服务端卡片启动/停止/控制台）
    scripts/build.mjs       Vite 构建 renderer + esbuild 打包 main/preload 为 CJS
    scripts/dist.mjs        electron-builder 打包脚本（pnpm dist / dist:dir；本地 Electron dist + 默认 npmmirror binaries 镜像；输出 dist-win，asar:false）
    build/icon.ico, icon.png  应用/EXE 图标
    dist-win/               打包输出（便携 EXE + win-unpacked；已 gitignore，不提交）
    e2e/smoke.mjs           Playwright Electron 冒烟测试与截图（默认英文；含中英文切换与重载持久化）
docs/                       HANDOFF.md / AGENTS.md / PITFALLS.md / MSA_LOGIN.md（Azure Client ID 注册与正版登录指引）/ APP_REVIEW.md（英文，面向 Mojang 应用审批的说明）
scripts/minimal-example.mjs 最小示例脚本（调用 CLI）
```

## 测试方式与输出格式

- 运行 `pnpm test` 执行 `packages/core/test/**/*.test.ts`（vitest，~3 秒）。测试不访问外网：
  - `downloader.test.ts`：本地 `node:http` 服务模拟正常/损坏/404/500/长度不符响应，验证哈希校验、重试、镜像回退、跳过与失败建议。
  - `rules-libraries.test.ts`：Mojang rules（os/arch/version/features）、旧版/现代 natives 解析、Fabric 风格库、profile 合并、镜像 URL 映射。
  - `versions.test.ts`：release 优先的版本匹配、通道（release/beta/alpha）、资源包不按加载器过滤、依赖选择；新增大版本族匹配（majorVersionFamily/gameVersionMatch/versionProfileMatch）、自动选择精确优先与同族回退、资源包同族规则。
  - `profile.test.ts`：锁文件校验与可读 JSON 往返、损坏文件容错、`lockMatchesProfile` 过期判断。
  - `materialize.test.ts`：复制/硬链接/符号链接（含回退）与复制↔共享切换、实验性开关门控。
  - `launch.test.ts`：参数替换、离线 UUID、Java 版本解析、26.4.1/Fabric 风格启动命令、natives 解压与路径穿越防护。
  - `server.test.ts` / `curseforge.test.ts`：EULA 模板与显式确认、服务端创建与哈希校验、自动端口分配/避让、常用配置读取与保存（server.properties 常用键与 server.json 内存、非法值/混合补丁不落盘）、CurseForge API Key 要求与解析。
  - `importers.test.ts`：semver/Maven 范围、NeoForge 版本映射/排序、Fabric/Forge/NeoForge/Quilt/旧 `mcmod.info` 模组检查、资源包格式检查、内置格式表、ServerManager v1 兼容/删除确认与 CAS 保留/`SERVER_NO_MODS`/本地模组导入-拒绝-强制-移除清理-重复添加。
  - `library-mods.test.ts`：模组适用侧（Modrinth client_side/server_side 映射、Fabric environment、旧 mcmod.info 标记、Forge 默认未知）、元数据读取 `inspectImportMetadata`、侧不匹配作为不兼容原因、`pickLibraryFileName`、资源库元数据保存/不覆盖已有字段、服务端从资源库导入（兼容/强制/重复/不存在/类型不符）。
  - `server-process.test.ts`：端口解析/setServerPort/allocateServerPort；ServerRunner EULA 与端口占用拒绝、mock 子进程启动参数/日志文件/Done 就绪/stdin stop 优雅停止/就绪前异常退出、保存的内存配置（-Xms/-Xmx）与 --memory 覆盖最大内存；importProfileToServer 保留版本/加载器、过滤仅客户端模组与资源包、forceKeep 标记。
  - `worlds.test.ts`：扫描 Profile/服务端世界只写 worlds.json 不复制 level.dat；Profile→Profile 复制/目标存在拒绝/改名/覆盖/同位置拒绝；Server↔Profile 双向复制、移除记录不删文件、来源缺失报 WORLD_SOURCE_MISSING。
  - `world-backup.test.ts`：NBT/level.dat 种子解析（Data.Seed 大整数、WorldGenSettings.seed 负数、无种子精简 NBT、LevelName/Version、损坏返回 null）；normalizeManualSeed（64 位边界/非法）；扫描记录种子；无种子世界手动种子设置/重扫保留/备份 seedManual/备份 manualSeed 选项/清除；备份副本写入 library/world-backups 并记录种子/体积/文件数/来源；来源运行中默认拒绝 WORLD_SOURCE_RUNNING 与 allowRunning 强制标记；备份恢复配置/服务端（覆盖/运行中拒绝）；删除备份不影响原始世界。
  - `profile-import-sides.test.ts`：getProfileModSides 从资源库索引元数据/文件内容/Modrinth 项目（mock fetch）解析适用侧；keepMods/excludeMods 逐模组保留与否及 excludedMods/skippedClientMods/forcedKeptMods 分类。
  - `auth.test.ts`：本地 mock Microsoft/Xbox/Minecraft 服务，覆盖设备码请求格式、pending/slow_down/expired/declined、XErr 与未拥有游戏、403 `Invalid app registration` 白名单错误映射、期望账号校验、取消、完整令牌链请求体、账号存储、令牌复用/自动刷新/轮换/撤销重登、多账号切换、命令行脱敏。
  - `fsutil.test.ts`：copyDirectory 递归复制、skip、取消、自身/子目录保护、符号链接重建。
  - `integration.test.ts`：用本地 HTTP 服务模拟完整 Mojang + Fabric + Modrinth + Microsoft/Xbox 生态（自定义 FetchLike 按 pathname 路由，POST 路由解析请求体），端到端覆盖：创建配置→自动选 release 版本与依赖→beta-only 失败与手动覆盖→类型不匹配/重复/加载器不兼容→安装→校验缓存→篡改/缺失/多余文件与损坏对象修复→实验性共享存储开启/关闭→重建索引不删除→dry-run 启动命令与旧版 natives 解压→自定义实例目录→资源库目录迁移/切回→正版设备码登录→dry-run 正版启动参数与日志脱敏→大版本匹配与任意版本强制覆盖（forceReasons）。
- 预期输出：`Test Files 17 passed (17)`，`Tests 165 passed (165)`。
- 桌面端 `pnpm e2e` 驱动真实 Electron 窗口：默认英文界面下新建 Fabric 游戏配置（Game Profiles）、按名字添加 sodium 并读回自动选中的具体版本、展开手动覆盖列表、从资源库导入模组弹窗空库提示（Not yet in the Library）、两步确认开启实验性共享存储再关闭并校验 config.json、服务端“从配置导入服务端”对话框（等待适用侧解析、sodium 不再显示未知、点击是/否滑块后摘要变化）与新建弹窗、资源库导入按钮/重建索引/类型下拉选择“世界”后显示世界与备份区域；设置页切换简体中文导航立即变为“游戏配置”且 config.json `language=zh`、切回英文、再次切中文后数据目录迁移并 reload 仍保持中文；账号错误 toast 英文断言。
- 类型检查：`pnpm typecheck` 无输出（退出码 0）。

## 关键约定

- **本地模组/资源包导入**：先做版本/加载器检查（Fabric semver / Forge·NeoForge Maven 范围 / `mcmod.info` / 资源包 `pack.mcmeta` 与内置格式表）；不兼容默认拒绝，需用户显式确认后强制导入（UI 勾选复选框 / CLI `--force`）。文件存 CAS（`source:'local'`、`pinnedVersionId=sha1`），Profile `Requirement.local` 记录 `allowIncompatible`/`reasons`；强制导入的文件启动时在日志/UI 警告但由游戏/加载器决定是否报错；原版配置不能导入模组（资源包不受限）；Quilt 只识别提示不支持；本地条目不可远端版本覆盖。见 PITFALLS #24。
- **模组适用侧与资源库导入**：`ModSide = client | server | both | unknown`；资源库 `LibraryObjectMeta.side`（模组必有）+ `modId/version/format`。Fabric `environment`（缺省 `*` → both）、旧 `mcmod.info` 的 `clientSideOnly/serverSideOnly`、Modrinth `client_side/server_side` 可判断；**Forge/NeoForge mods.toml 无标准模组级侧字段 → unknown**（不要用依赖项 `side` 推断）。`ImportTarget.environment`（默认 client / 服务端为 server）参与导入检查：仅客户端模组 → 服务端或仅服务端模组 → 客户端会给出不兼容原因，允许强制导入。旧资源库模组缺 side 时由 `listLibraryFiles`/检查/导入读取字节补全（`inspectImportMetadata`；unknown 也缓存）；`registerObject` 只覆盖已定义字段。从资源库导入：`importFileToLibrary`、`listLibraryFiles`、`inspectLibraryImport`/`importLibraryObject`（Profile）、`inspectServerLibraryMod`/`importServerLibraryMod`（服务端）；条目为 `source:'local'`，若资源库仅有非 SHA1 对象则补写 SHA1 对象，文件名由 `pickLibraryFileName` 生成（标题 → modId-version.jar）。CLI：`library import/list`、`profile import-library`、`server import-library-mod`。见 PITFALLS #25–#27。
- **服务端进程与端口**：`ServerRunner`（`context.startServer/stopServer/...`）启动前检查 EULA 已同意、端口空闲（`probePortAvailable`）、启动文件存在，用 `JavaService.ensureJava` 选 Java 后在服务端目录 spawn（jar 型 `-jar <jar> nogui`；Forge/NeoForge `@user_jvm_args.txt @win/unix_args.txt nogui`），stdout/stderr 行收集最近 300 行并写 `<serverDir>/logs/lumen-server-*.log`，`Done (...)!` 才置 running；停止默认 stdin `stop\n` 等待（默认 20s）超时/force 强杀；桌面端事件 `server-log`/`server-state`，`before-quit` 先尝试停止全部运行中服务端；运行中禁止删除服务端（`SERVER_RUNNING`）与切换数据目录（`DATA_DIR_BUSY`）。创建服务端时 `allocateServerPort` 从 25565 起自动避让已有实例 `server.properties` 端口与系统占用（`isPortAvailable` 可注入测试）；`ServerDetails.port/levelName` 解析自 server.properties；启动时端口被占用报 `SERVER_PORT_IN_USE`。见 PITFALLS #28–#29。
- **服务端常用配置**：`serverConfig.ts` 解析/校验 `server.properties` 的 `server-port`、`motd`、`online-mode`、`max-players`、`view-distance`、`simulation-distance`、`difficulty`、`gamemode`、`pvp`、`white-list`、`enforce-whitelist`、`allow-flight`、`enable-command-block`、`spawn-protection`（`level-name` 只读不通过补丁改）与 `server.json` 的 `java: {minMemoryMb,maxMemoryMb}`（默认 512 与 `javaMajor>=25?4096:2048`）；`ServerManager.updateServerConfig` 先完整校验再写 `server.properties`（`setServerProperty` 替换/追加，保留其它键）与 `server.json`，失败抛 `SERVER_CONFIG_INVALID` 且不部分写入；`LauncherContext.updateServerConfig` 在服务端运行中拒绝（`SERVER_RUNNING`，避免 server.properties 被退出时的服务端覆盖且需重启生效）。`ServerRunner.start` 使用保存的 `-Xms/-Xmx`（`--memory` 仅覆盖最大内存）；`launchHint(details)` 默认用保存内存（不要显式传固定默认值）；UI `ServerConfigDialog` 显示保存后启动命令预览、运行中禁保存并提示；IPC `servers.updateConfig`；CLI `server config <id> [flags]` 查看/修改。见 PITFALLS #38。
- **从配置导入服务端**：`context.importProfileToServer({profileId, name?, forceKeep?, keepMods?, excludeMods?})` 保留 MC 版本与 loader 类型/版本，遍历 `profile.mods` 经唯一后端入口 `resolveRequirementSide`（local.side → 锁文件 side → 资源库索引元数据 local/locked sha1 → CAS 文件 `inspectImportMetadata` → Modrinth 项目 client_side/server_side 缓存 → unknown；`getProfileModSides(profileId)` / IPC `profiles.modSides` 供对话框使用）判定 side；默认过滤仅客户端模组（`skippedClientMods`）与全部资源包；`keepMods`/`forceKeep` 强制保留仅客户端（本地写 `allowIncompatible`+原因，记为 `forcedKeptMods`），`excludeMods` 手动排除非客户端模组（`excludedMods`，keep 优先），匹配候选含 project/projectId/`source:project`/`source:projectId`/title/local modId；逐个 `addServerMod`，失败收集 `failedMods`。UI `ImportProfileServerDialog` 每模组“是-否”保留滑块（默认仅客户端=否）与实时摘要，IPC `profiles.modSides`；CLI `server import-profile [--force-keep]... [--exclude]...`。见 PITFALLS #30、#32。
- **世界（路径引用与备份）**：资源库页类型下拉框含“世界”选项（选中显示 `WorldsPanel`，非对象表 kind）。`WorldStore` 在 `<libraryRoot>/worlds.json` 记录来源（profile/server + sourceId + relativePath + seed + manualSeed）；`scanWorlds` 只扫描 Profile `saves/*` 与服务端 `<level-name>`（需 `level.dat`）并记录路径与种子（`parseLevelDat` 支持 Data.Seed / Data.WorldGenSettings.seed；若 level.dat 不含种子则为 null，不视为解析失败），不哈希/不复制/不统计大小；`manualSeed` 为用户手动种子（`normalizeManualSeed` 校验 64 位有符号整数，优先于自动 seed；`setWorldManualSeed(worldId, seed|null)` / IPC `worlds.setSeed`；扫描保留手动种子；清除后恢复自动读取）；`WorldView.sourceRunning` 标记来源运行中；`createWorldBackup(worldId,{manualSeed?})` 备份时可传手动种子并写入世界记录，备份记录优先手动种子并标记 `seedManual`。`importWorldToProfile` 复制到目标 Profile `saves/<name>`（可 `targetName`），`importWorldToServer` 复制到服务端 `<level-name>`；目标存在默认 `WORLD_TARGET_EXISTS`（`overwrite` 才先删后复制，永久删除）、同位置 `WORLD_SAME_LOCATION`、来源/目标运行中拒绝（`GAME_RUNNING`/`SERVER_RUNNING`）；`removeWorld` 只删记录。**世界备份**：`createWorldBackup(worldId,{allowRunning?})` 把完整世界副本复制到 `<libraryRoot>/world-backups/<id>/world` 并写入 `world-backups/index.json`（种子、体积 sizeBytes、文件数 files、来源、createdAt、forcedWhileRunning）；来源运行中默认抛 `WORLD_SOURCE_RUNNING` 并说明风险，只有显式 `allowRunning:true`（UI 风险勾选/CLI `--force-running`）才强制备份；`listWorldBackups`、`deleteWorldBackup`（仅删副本与记录，不影响原始世界）、`restoreWorldBackupToProfile/Server` 复用复制保护。备份副本属于资源库目录（随库迁移）但不属于 CAS 对象索引（不计入对象统计/引用计数/重建索引）。UI `WorldsPanel` 世界种子列（手动徽标 + “设置种子…”/`SeedDialog`）、备份弹窗（种子缺失时提示 + 可选手动种子输入；运行中风险提示+必勾选确认）、备份表格（种子/手动徽标/体积/文件数/恢复/删除）；CLI `world scan/list/remove/import-profile/import-server/backup/backups/restore/restore-server/delete-backup/set-seed`。见 PITFALLS #31、#33–#36。
- **Forge / NeoForge**：解析会运行官方安装器（`loader-installs/client-<type>-<mc>-<ver>`，marker `.lumen-installed.json`），Forge 客户端带 URL 为空但由安装器本地生成的 `localArtifact`（`net.minecraftforge:forge:...:client`），必须从安装目录校验并 `addBuffer` 入库 CAS（PITFALLS #20）。NeoForge 官方 Maven 不可达时自动重打包安装器为 BMCLAPI 镜像（含 `+`→`%2B`）并用 `ensureObject` 预下载依赖库到 CAS 再复制到安装目录（429 退避），锁文件 URL 还原官方（PITFALLS #19）。
- **服务端**：`ServerManager` 支持 vanilla/paper/purpur/fabric/forge/neoforge；`server.json` v2（`launch`、`loaderVersion`、`mods`/`lockedMods`）兼容旧 v1。删除必须 `{confirmed:true}`（UI 二次确认 / CLI `--yes`），只删 `servers/<id>` 不动资源库。仅 Fabric/Forge/NeoForge 可加模组（其它 `SERVER_NO_MODS`），模组下载入库后复制到 `mods/`，移除时只删此前接管的过期文件；EULA 仍只能显式确认后写入 `eula=true`（PITFALLS #23）。
- **模组/资源包版本匹配与强制覆盖**：`majorVersionFamily` 取版本号前两段数字（26.4.1/26.4 → 26.4；1.21.11 → 1.21），`gameVersionMatch` 返回 exact/major/none；`filterVersionsForProfile`/`selectVersionForProfile` 接受精确或同大版本族版本并优先精确匹配（加载器仍需匹配，资源包不检查加载器）；自动解析时 Modrinth/CurseForge **不要**把精确版本过滤传给服务端 API（`listVersions`/`listFiles` 不带 game_versions/gameVersion 查询），统一客户端筛选。手动固定（pinned）允许任意版本（只保留项目归属与 vanilla 禁模组校验），不匹配原因（gameVersionMatch=none 或 mod 加载器未声明）写入 `LockedModFile.forceReasons`，启动日志（GameLauncher/ServerRunner）警告但不阻止启动；UI 手动覆盖单选不再禁用不匹配版本，显示精确匹配/大版本兼容/游戏版本不匹配/加载器不匹配徽标；`ProjectVersionOption` 含 `matchLevel`/`loaderMatch`。见 PITFALLS #37。
- **所有下载必须校验哈希**（Mojang 元数据/库/资源为 SHA1，Modrinth 优先 SHA1+SHA512，Paper 为 SHA256，Purpur 仅发布 MD5；无哈希的一律拒绝并报 `MISSING_HASH`）。下载先写带随机后缀的临时文件，校验通过后原子重命名；失败按次数重试并回退到另一个下载源（官方 ↔ BMCLAPI）。
- **错误信息必须人类可读**：`LauncherError(message, { code, suggestion })`；UI 以 toast 显示 message + “建议：suggestion”；CLI 输出 `错误：…` / `建议：…`。
- **实验性共享存储默认关闭**（`config.json` 的 `experimentalSharedStorage=false`）。关闭时即使配置选择 `shared` 也强制走 `copy`；开启在 UI 中需两步确认并列出风险文案；关闭后实例在下一次校验/启动前自动恢复为真实副本（通过比较源/目标 inode 识别硬链接，绝不把链接误当副本）。
- **引用计数仅用于展示**：`recomputeUsage` 在每次 Profile 变更/安装/启动前重扫；`library/objects` 从不因引用计数或“重建索引”被删除；`rebuildIndex` 只更新 `index.json`/`usage.json` 并把哈希不符的对象标记为 `verified:false`。
- **正版账号（Microsoft 设备码）**：`config.account.type`（`offline` 默认 / `microsoft`）；第三方启动器必须自备 Azure 公共客户端应用的 `auth.msClientId`（或环境变量 `LUMEN_MS_CLIENT_ID`），不内置 Client ID；设备码流程只在微软官方页面输入账号密码，启动器不接触/不保存手机号或邮箱；`accounts.json` 只保存公开身份与 `plain:` 前缀密文令牌（文件权限尽量 0600）；自建 Client ID 需通过 Mojang 的 Minecraft Services 白名单审批（`login_with_xbox` 403 `Invalid app registration` → `MC_APP_NOT_ALLOWLISTED`，见 `docs/MSA_LOGIN.md`）；桌面端将登录/启动日志追加到 `<数据目录>/logs/launcher.log`（不含令牌）；启动日志与 `--dry-run` 打印的命令行必须经 `redactCommand` 把 `--accessToken` 等脱敏为 `***`；正版启动参数 `userType=msa`、真实 `--accessToken/--uuid/--xuid/--username`，令牌临近过期（30 分钟）自动刷新，凭据被撤销时返回 `MSA_RELOGIN_REQUIRED`。详细步骤与错误表见 `docs/MSA_LOGIN.md`。
- **可修改目录**：数据目录（桌面端改：迁移/切换 + `<userData>/launcher-location.json` 指针 + 界面重载；环境变量 `LUMEN_DATA_DIR` 优先级最高，测试可用 `LUMEN_USER_DATA_DIR` 隔离 userData）；资源库目录 `config.libraryDir`（`switchLibraryDir({newDir, migrate})`，旧目录不删除；`library-dir` CLI 配置不自动迁移）；每个 Profile 的实例目录 `Profile.instanceDir`（非结构性修改，不使锁文件失效；新目录在下次启动校验时从资源库重新物化）。迁移用 `copyDirectory`（符号链接按原目标重建，硬链接复制为独立副本）。
- **外观主题**：`config.appearance = { theme: dark|light|system, accent: emerald|blue|violet|amber|rose }`；App.tsx 根据配置设置 `<html data-theme data-accent>`，“跟随系统”监听 `prefers-color-scheme`；全部颜色走 `styles.css` 顶部 CSS 变量（`color-mix()` 派生强调色透明度）；语义色（`--green-* / --blue-* / --amber-* / --red-* / --purple-*`）不随强调色变化；修改 `:root` 定义时注意不要把字面量误替换成 `var(--accent)`（见 PITFALLS #15）。
- **EULA 永不静默接受**：`ServerManager.create` 只写 `eula=false` 模板与 `server.properties` 模板；`acceptEula` 必须收到 `{confirmed:true}` 且 UI 中需勾选复选框；CLI 需 `--yes`。
- **锁文件即 Profile**：`profiles/<id>.json` 固定字段顺序、pretty JSON，包含 `mods/resourcepacks` 的用户声明（含 `mode: auto|pinned`、`channel`、`pinnedVersionId`）与 `locked` 解析结果（生效版本、全部 classpath 库及哈希、资源索引、模组实际版本/哈希/URL）。修改声明字段后若解析失败，配置仍会保存但 `locked` 被移除，UI 会展示错误并允许展开手动覆盖。
- **临时文件命名**：所有原子写使用 `*.tmp-<pid>-<random>`，避免并发写冲突。主进程中 `LauncherContext` 通过缓存的 Promise 单例初始化。
- **界面语言（i18n，默认英文）**：`config.language: en|zh` 默认 `en`。中文源文本保留在 JSX/TS 中作为词条键，不要为新增界面文案逐个改成 key；新增中文文案后需把对应词条加入 `packages/desktop/src/shared/i18n-en.json`（长动态句用片段词条或以完整模板为准，HTML 实体键需解码后匹配），否则英文模式会残留中文。渲染层 `setUiLanguage` 依据 `config.language` 切换并在英文模式用 MutationObserver 翻译 DOM；主进程原生对话框标题需按 `context.config.language` 调用 `translateUiText`。切换语言时注意 `trackedText/trackedEls` 追踪（重复切换 en→zh→en→zh 必须仍能恢复中文，见 PITFALLS #39）。
- **Windows 打包**：`pnpm dist`（portable x64）输出 `packages/desktop/dist-win/Lumen-Launcher-<version>-portable.exe` 与 `win-unpacked/`，均被 `.gitignore` 忽略；`packages/desktop/package.json` 的 `build` 配置 `asar:false`、`directories.output: dist-win`（旧 `dist`/`release` 目录可能被占用锁定，不要作为输出）。修改 Electron 依赖或 electron-builder 后若 `require('electron')` 指向缺 `dist` 的 pnpm peer 副本，会导致打包/启动失败，需保证本地 electron 二进制已就绪；打包与镜像坑见 PITFALLS #40。仅声称 Windows 10 x64 实机验证。
- **前端不直接依赖 core 的运行时值**：renderer 仅通过 `window.lumen.invoke/onEvent`（preload script + IPC）调用主进程；只从 `@lumen/core` 导入类型（`import type`，Vite 编译后擦除）；主题/强调色等枚举常量在 renderer 侧以字面量再声明，避免把 Node 模块打进浏览器包（PITFALLS #16）。

## 数据目录布局（默认 `%APPDATA%\LumenLauncher\data`，可由 `LUMEN_DATA_DIR` 覆盖）

```
config.json                 用户配置（language: en|zh 默认 en、下载源、实验性开关、CurseForge Key、Java、账号类型/离线用户名、auth.msClientId、libraryDir、appearance、并发数）
accounts.json               Microsoft 正版账号（公开身份 + plain: 前缀密文令牌；权限尽量 0600；不可分享）
profiles/<id>.json          Profile 锁文件（人类可读 JSON；可含 instanceDir 自定义实例目录）
library/objects/<xx>/<hash> 内容寻址资源库（sha1 为主键；sha256-only 如 Paper 用 sha256）
library/index.json          对象元数据（kind/name/source/size/verified…；模组另有 side/modId/version/format）
library/worlds.json         世界路径引用记录（WorldRecord[]；来源、相对路径、seed、扫描时间；不含世界文件本体）
library/world-backups/<id>/world   世界备份副本（完整复制的世界目录；随资源库迁移）
library/world-backups/index.json  世界备份索引（id/name/source/seed/sizeBytes/files/createdAt/forcedWhileRunning）
library/usage.json          引用计数（hash → {count, profiles[]}，仅展示）
meta/                       版本清单、版本 JSON、资源索引、加载器 profile/版本缓存（forge-versions/promotions、neoforge-versions、fabric-game-versions 等）、pack_formats.json（可选缓存）、JRE 清单与运行时（meta/jre/）
loader-installs/            Forge / NeoForge 客户端加载器安装目录（client-<type>-<mc>-<ver>/，含 versions/ 与 libraries/，供解析与入库）
instances/<profileId>/      客户端实例（复制或共享的 libraries/ assets/ versions/ mods/ resourcepacks/ log4j2.xml natives/ logs/ .lumen/；若 Profile 指定 instanceDir 则改为该目录）
（<Electron userData>/launcher-location.json：数据目录指针，仅桌面端使用，不在数据目录内）
servers/<serverId>/         服务端实例（server.properties、eula.txt、server.json（含可选 java.minMemoryMb/maxMemoryMb）；jar 型含服务端 jar，Fabric 含 fabric-server-launch.jar/server.jar/libraries/，Forge/NeoForge 含 libraries/.../win_args.txt|unix_args.txt、run.bat/run.sh、user_jvm_args.txt；模组型含 mods/；主世界 <level-name>/；启动日志 logs/lumen-server-*.log），与客户端实例严格分离
```

## 跨平台说明

- 内核所有路径拼接用 `node:path` / 正斜杠相对路径 + 拆分拼接；路径分隔符（classpath 用 `platform.pathSeparator`）、可执行文件名（`java` / `java.exe`）、Mojang 运行时平台键（`windows-x64` / `mac-os-arm64` / `linux` 等）、常见 Java 安装目录（Windows Program Files、macOS `/Library/Java/JavaVirtualMachines`、Linux `/usr/lib/jvm`）均已按平台分支。
- 规则匹配的 `os.name` 使用 Mojang 约定：`win32→windows`、`darwin→osx`、其余→`linux`；默认数据目录按平台区分（Windows `%APPDATA%\LumenLauncher\data`、macOS `~/Library/Application Support/LumenLauncher/data`、Linux `$XDG_DATA_HOME/lumen-launcher`）。
- 共享存储：硬链接要求同分区，跨分区/无权限时自动回退符号链接；Windows 符号链接需要开发者模式或管理员权限，否则回退硬链接；两者都失败时给出可读错误并建议改用复制。
- macOS 上现代版本 JSON 对 `natives-macos` 与 `natives-macos-arm64` 都只写 `os.name=osx` 规则；按本实现（与 HMCL 一致）这些分类器 jar 全部进入 classpath，由 LWJGL 等运行时按自身架构挑选（尚未在 macOS 实机验证，见 HANDOFF 已知限制）。
