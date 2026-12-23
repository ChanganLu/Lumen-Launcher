# 归档说明

本目录用于按治理要求保存旧版本的临时文件（旧实验脚本、配置、运行日志、结果等）。

## v0.4.0（2026-12-23）

- 本次大版本启动时工作区根目录没有需要归档的已跟踪临时文件/脚本；本轮探测与真实验证产生的临时产物（安装器探测、日志、本地测试模组、临时 Profile）均位于被 `.gitignore` 忽略的 `.dev-data/`（如 `.dev-data/probe/`、`.dev-data/loader-installs/`、`.dev-data/servers/`），未纳入仓库，也未移动到 `archive/` 以免将二进制安装器与大体积日志提交进 Git。
- v0.4.0 的临时验证服务端实例（Fabric / Forge / NeoForge 各一个）已在验证后通过 `server delete --yes` 删除；`.dev-data/probe/` 中的旧探测文件保留在本机开发数据目录中供参考，可随时删除。
