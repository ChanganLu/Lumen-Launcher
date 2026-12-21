# Lumen Launcher

Minecraft Java 版启动器（Windows 优先，内核可跨平台）：配置（Profile）与可读锁文件、按内容寻址的资源库、带哈希校验与镜像回退的自动下载、实验性共享存储（硬链接/符号链接，默认关闭）、引用计数仅用于展示，以及游戏启动与服务端管理（Paper / Purpur / Vanilla）。

- 内核：`packages/core`（TypeScript，纯 Node，跨平台；含 11 个测试文件 109 个单元/集成测试）
- 命令行：`packages/cli`（`lumen`）
- 桌面端：`packages/desktop`（Electron + React + Vite，Windows 优先）
- 文档：[docs/AGENTS.md](docs/AGENTS.md)（构建/测试/目录约定）、[docs/MSA_LOGIN.md](docs/MSA_LOGIN.md)（正版登录 Azure Client ID 注册指引）、[docs/PITFALLS.md](docs/PITFALLS.md)（踩坑）、[CHANGELOG.md](CHANGELOG.md)、[docs/HANDOFF.md](docs/HANDOFF.md)

## 快速开始

```bash
pnpm install          # 首次安装依赖（.npmrc 已配置 Electron 镜像）
pnpm typecheck        # 类型检查
pnpm test             # 内核单元/集成测试（离线可跑）
pnpm build            # 构建 CLI 与桌面端
pnpm start            # 启动桌面端（需先 build）
pnpm example:minimal  # 最小示例：MC 26.4.1 + Fabric + Sodium，自动下载并启动到主菜单
```

## 当前功能一览

- **配置**：新建/编辑/删除；Minecraft 版本 + 加载器（原版 / Fabric，加载器版本可自动或指定）；模组与资源包可只指定项目名（自动选匹配当前 MC+加载器的最新 release 版本，界面显示最终选中的具体版本号）或展开手动覆盖（固定任意版本 / 调整通道 / 选择 beta/alpha）；JVM 内存与额外参数、Java 路径覆盖、分辨率、存储策略、**自定义实例（游戏）目录**。锁文件 `profiles/<id>.json` 人类可读并记录资源引用、加载器版本、JVM 参数与手动覆盖项。
- **正版账号（Microsoft 设备码登录）**：`离线账号` 与 `Microsoft 正版账号` 可切换；在微软官方页面输入设备码完成授权（密码/手机号不经过启动器），自动换取 Xbox Live → XSTS → Minecraft 令牌并保存玩家名/UUID/XUID/皮肤；多账号管理、令牌自动续期；启动日志中访问令牌自动脱敏。第三方启动器需自备 Azure 应用 Client ID（免费注册约 2 分钟，见 [docs/MSA_LOGIN.md](docs/MSA_LOGIN.md)）。
- **目录设置**：可更改启动器数据目录（迁移全部数据或切换空目录，指针自动记忆）、资源库目录（迁移/恢复默认，旧目录不删除）以及每个配置的实例目录。
- **外观主题**：深色 / 浅色 / 跟随系统 + 5 种强调色（翡翠绿、星蓝、紫罗兰、琥珀、玫红），立即生效并保存在 config.json。
- **下载与镜像**：Mojang 版本清单/版本 JSON/依赖库/资源（SHA1）、Fabric Meta（含 Maven 校验侧车补全）、Modrinth（SHA1/SHA512，必需依赖递归解析）、CurseForge（必须配置 `x-api-key`）、Paper（Fill v3，SHA256）、Purpur（MD5）、Vanilla 服务端（SHA1）。官方源（默认）与 BMCLAPI 可切换，失败自动重试并回退另一源，进度以事件推送。
- **资源库**：内容寻址（`library/objects/`）、`重建索引`（只修复展示计数与元数据，绝不删除对象）、引用计数仅用于显示“被 N 个 Profile 使用”。
- **物化与实验性共享存储**：默认 `copy`；`config.json` 的 `experimentalSharedStorage`（默认 `false`）开启需两步确认并展示风险文案；开启后可选 `shared`（硬链接/符号链接，失败自动回退另一种）；关闭后启动前自动恢复真实副本。启动前校验文件存在性、大小、哈希（stat 缓存）与物化形态，缺失/损坏自动补下或从资源库重新物化，清理实例中多余的模组文件。
- **启动**：合并加载器 profile、构建 classpath/JVM/游戏参数、规划 natives 子目录并解压旧版 natives、按游戏版本选择 Java（PATH/`JAVA_HOME`/常见目录/已下载运行时；缺失时可自动下载 Mojang 运行时）、同步输出日志并记录 `logs/lumen-launch-*.log`。
- **服务端**：独立目录 `servers/<id>/`（与客户端 `instances/` 严格分离），生成 `server.properties` 与 `eula=false` 模板；写入 `eula=true` 必须由用户在界面勾选确认（CLI 需 `--yes`）。

## 数据与目录

默认数据目录：Windows `%APPDATA%\LumenLauncher\data`（可用 `LUMEN_DATA_DIR` 或 CLI `--data-dir` 覆盖；macOS/Linux 见 `docs/AGENTS.md`）。
