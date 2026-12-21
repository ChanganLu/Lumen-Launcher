# CHANGELOG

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
