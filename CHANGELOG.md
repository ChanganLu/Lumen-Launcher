# CHANGELOG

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
