# 项目：Minecraft 启动器（含资源库、自动下载与实验性共享存储）

> **交接状态（2026-12-21，版本 v0.2.0，分支 master）**
> 本轮已完成内核 + CLI + Electron 桌面端 + 真实游戏启动验证。新会话请先读本节，再读下方原始需求与 `docs/AGENTS.md`、`docs/PITFALLS.md`、`CHANGELOG.md`。

## 交接状态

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
