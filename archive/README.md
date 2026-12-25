# 归档说明

本目录用于按治理要求保存旧版本的临时文件（旧实验脚本、配置、运行日志、结果等）。

## v0.4.0（2026-12-23）

- 本次大版本启动时工作区根目录没有需要归档的已跟踪临时文件/脚本；本轮探测与真实验证产生的临时产物（安装器探测、日志、本地测试模组、临时 Profile）均位于被 `.gitignore` 忽略的 `.dev-data/`（如 `.dev-data/probe/`、`.dev-data/loader-installs/`、`.dev-data/servers/`），未纳入仓库，也未移动到 `archive/` 以免将二进制安装器与大体积日志提交进 Git。
- v0.4.0 的临时验证服务端实例（Fabric / Forge / NeoForge 各一个）已在验证后通过 `server delete --yes` 删除；`.dev-data/probe/` 中的旧探测文件保留在本机开发数据目录中供参考，可随时删除。

## v0.5.0（2026-12-24）

- 本次大版本启动时工作区根目录仍没有需要归档的已跟踪临时文件/脚本；本轮真实验证使用的测试模组（`client-only.jar`、`server-only.jar`、`both-sides.jar`）、测试资源包（`demo-rp-ok.zip`）、临时 Fabric 服务端 `lib-test-server` 与资源库测试对象均位于 gitignored `.dev-data/`（服务端实例已在验证后删除，测试对象保留在本地资源库中供参考），未纳入仓库。

## v0.6.0（2026-12-24）

- 本次大版本启动时工作区根目录没有需要归档的已跟踪临时文件/脚本；本轮真实验证创建的临时 Fabric 服务端 `imported-fabric-server`、其生成的主世界与复制到测试 Profile 的世界副本（`ImportedServerWorld`）均已在验证后清理，资源库世界记录已移除；临时 vitest 冒烟测试文件已删除。所有探测产物仍位于 gitignored `.dev-data/`。

## v0.6.1（2026-12-24）

- 本次小版本没有产生需要归档的临时文件/脚本；修复验证仅在单元测试与全新临时目录的 E2E 中进行，未触碰用户真实数据目录。

## v0.7.0（2026-12-24）

- 本次大版本启动时工作区根目录没有需要归档的已跟踪临时文件/脚本；本轮真实验证创建的测试世界 `BackupTestWorld`、恢复出的 `RestoredBackupWorld` 副本、世界记录以及 `library/world-backups/` 测试备份均已在验证后清理；探测临时产物仍在 gitignored `.dev-data/`。

## v0.7.1（2026-12-24）

- 本次小版本仅新增手动世界种子支持与测试；真实验证用的 `NoSeedWorld`、世界记录与备份已在验证后清理；未复制或提交用户提供的 `level.dat` 文件。

## v0.8.0（2026-12-24）

- 本次大版本仅在 `.dev-data` 测试 Profile 中临时添加并移除了真实 Modrinth 模组 gca 与资源包 protect-my-eyes 验证匹配/强制覆盖，已恢复 Profile 为仅 Sodium；无已跟踪临时文件需要归档。

## v0.9.0（2026-12-25）

- 本次大版本验证用测试服务端 `Config Test Server` 已在 `.dev-data` 中创建、修改配置并删除；工作区根目录没有需要归档的已跟踪临时文件，探测产物仍在 gitignored `.dev-data/`。

## v1.0.0（2026-12-25）

- 本次大版本新增界面中英文切换与 Windows 便携 EXE 打包；工作区根目录没有需要归档的已跟踪临时文件。临时翻译辅助文件（`.dev-data/zh-*.json`、`_translate_fragments.mjs`、`_extract_zh*.cjs`、`_changelog_100.md`、`_handoff_100.md`、`_pitfalls_100.md` 等）均位于 gitignored 的 `.dev-data/`，验证后清理；打包产物在 `packages/desktop/dist-win/`（gitignored，发布 Release 时作为附件上传）；旧构建目录 `packages/desktop/release`、`packages/desktop/dist` 在本机可能因文件锁定残留，均已忽略且未纳入仓库。
