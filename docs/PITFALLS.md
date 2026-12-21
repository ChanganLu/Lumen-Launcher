# PITFALLS —— 真实踩过的坑

每条包含：现象、调查方法与查清的机制、避坑手段。已修复的条目保留，不删除。

## 1. PaperMC API v2 已下线（HTTP 410 sunset）

- **现象**：`https://api.papermc.io/v2/projects/paper` 返回 410：`This API version has been sunset and is no longer available`。
- **调查**：直接请求 v2 各端点均被拒绝；搜索/查看 PaperMC 文档发现现行接口为 **Fill v3**：`https://fill.papermc.io/v3/projects/paper`、`/v3/projects/paper/versions/{mc}/builds`。实测 2026-12 可用，返回构建列表（`channel: STABLE|ALPHA…`）与 `downloads["server:default"]`（含 `url`、`checksums.sha256`、`size`）。
- **避坑**：服务端 Paper 实现直接使用 Fill v3；校验 SHA256；挑选构建时优先 `STABLE`，否则取最新。不要照抄旧教程的 `/v2/projects/paper/versions/{v}/builds/{b}/downloads/...`。

## 2. Fabric profile JSON 中的 fabric-loader 库没有任何哈希

- **现象**：解析真实 MC 26.4.1 + Fabric 0.20.1 时报错：`依赖库缺少校验哈希，无法安全下载：net.fabricmc:fabric-loader:0.20.1`。
- **调查**：官方 `https://meta.fabricmc.net/v2/versions/loader/26.4.1/0.20.1/profile/json` 中 asm/sponge-mixin 等库带 md5/sha1/sha256/sha512/size，但 `net.fabricmc:fabric-loader:0.20.1` 只有 `url`；`/v2/versions/loader/{mc}/{loader}` 的 `launcherMeta.libraries.common` 也不含 fabric-loader 本身。而 Fabric Maven 仓库提供标准校验侧车文件：`.../fabric-loader-0.20.1.jar.sha1|sha256|sha512|md5` 均为 200；BMCLAPI 的 `/maven/...` 不提供侧车文件（404）。
- **避坑**：`FabricService` 对缺少哈希的库按 `.sha1 → .sha512 → .sha256` 顺序抓取 Maven 侧车文件补全（BMCLAPI 404 时由 HttpClient 自动回退官方源）；补全后的 JSON 作为规范内容写入缓存，保证 `profileSha1` 与 CAS 中对象一致；读取旧缓存时若仍有缺哈希的库会重新补全并重写缓存。缺失任何哈希的库一律拒绝下载（`MISSING_HASH`）。

## 3. 现代版本（1.19+/26.x）的 natives 结构与旧版完全不同

- **现象**：26.4.1 与 1.21.11 的版本 JSON 里找不到 `natives` 映射与 `downloads.classifiers`；`org.lwjgl:lwjgl:3.4.3-mojang:natives-windows` 这类带第 4 段分类器的库直接列在 `libraries` 中，且规则只按 `os.name` 过滤（macOS 的 `natives-macos` 与 `natives-macos-arm64` 规则都只写 `osx`）。旧版（如 1.8.9）则是 `natives: { windows: "natives-windows-${arch}" }` + `downloads.classifiers`。
- **调查**：检查真实版本 JSON；对照 HMCL 源码（`Library.isNative()`、`DefaultLauncher.decompressNatives`、`getClasspath`）：现代分类器库被视为普通 classpath 库（不解压、不排除），由 LWJGL/JNA/Netty 在运行时从 classpath 自行提取到 JVM 参数给出的目录；只有旧版 `natives` 映射的分类器 jar 才解压到 natives 目录。实际启动 26.4.1 日志出现 `Backend library: LWJGL version 3.4.3-snapshot`，证明该方式可行。
- **避坑**：`resolveLibraries` 同时支持两套格式：有 `natives`+`classifiers` 的走旧版解压路径（`${arch}` 替换为 32/64），其余库（含 `:natives-*` 分类器库）走 classpath；后者依靠 `rules` 过滤 OS，macOS 的 x64/arm64 两个分类器 jar 都进 classpath 交给 LWJGL 自选。

## 4. 26.x 的 JVM 参数把 natives 拆成了多个子目录

- **现象**：26.4.1 的 `arguments.jvm` 为 `-Djava.library.path=${natives_directory}/java`、`-Djna.tmpdir=${natives_directory}/jna`、`-Dorg.lwjgl.system.SharedLibraryExtractPath=${natives_directory}/lwjgl`、`-Dio.netty.native.workdir=${natives_directory}/netty`；而 1.21.11 是 `-Djava.library.path=${natives_directory}`。若只创建 `natives/` 而忽略子目录，旧版 natives 解压位置会与 `java.library.path` 不一致。
- **调查**：对照 HMCL `DefaultLauncher`：从 `-Djava.library.path=${natives_directory}/xxx` 推断实际解压目录（限 `natives` 目录内），其它子目录由各库运行时自行创建；实际启动验证通过。
- **避坑**：`planNativeDirectories()` 从**尚未替换占位符**的 JVM 参数模板中提取 `${natives_directory}/子目录` 并创建（拒绝 `..` 越界）；旧版 natives jar 解压到 `java.library.path` 指向的子目录。注意：传给 `prepareNatives` 的必须是模板参数而不是已替换后的参数（踩过这个坑：已替换后正则匹配不到 `${natives_directory}`，导致解压到了 `natives/` 而非 `natives/java`，单测发现并修正）。

## 5. Mojang Java 运行时清单 URL 已变更；raw 文件可直接下载

- **现象**：记忆中的 `https://launchermeta.mojang.com/v1/products/java-runtime/2ec0f9c7-ea48-4b1c-9e2a-4d1e5f3c8a9a/all.json` 返回 404。
- **调查**：现行清单为 `https://piston-meta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json`（BMCLAPI 对应路径同样可用）；组件条目 → `manifest.url`（SHA1 校验）→ `files` 映射；每个文件有 `downloads.raw`（未压缩，带 sha1/size/url）与 `downloads.lzma`，下载 raw 即可，无需引入 LZMA 解码器。实测下载 `java-runtime-delta`（Java 21）402 个文件 95.8 MB 后可直接执行。
- **避坑**：代码中保存清单 URL 常量并缓存 `meta/jre_manifest.json`；优先使用 raw 下载；按平台键（`windows-x64`/`mac-os-arm64`/`linux` 等）与组件名选取条目；写 `runtime.json` 标记并记录可执行文件相对路径（兼容 macOS 的 `Contents/Home/bin/java` 布局候选）。

## 6. 物化策略切换与修复：仅比较“大小一致”会留下损坏文件/硬链接

- **现象 A**：集成测试中“同大小篡改实例文件”进入修复流程后报 `REPAIR_FAILED`：修复循环调用 `strategy.materialize`，`CopyStrategy.isSatisfied` 只比较大小与 inode，认为损坏的目标文件“已满足”，于是没有覆盖。
- **现象 B**：从共享（硬链接）切回复制时，若只检查文件存在与大小，硬链接会被误判为普通副本；此后游戏/用户改写实例文件会直接改写资源库对象，污染其它实例。
- **调查**：通过 inode（`stat(path, {bigint:true})` 的 `ino/dev`）判断源与目标是否同一文件对象；修复流程必须先删除损坏目标再物化。
- **避坑**：
  - `CopyStrategy.isSatisfied`：要求目标是普通文件、非符号链接、大小一致且 `ino/dev` 与资源库对象不同（是硬链接则返回 false，触发替换）。
  - `SharedStrategy.isSatisfied`：同一 inode（硬链接）或符号链接指向源文件都算满足。
  - `Installer.ensureInstance` 修复时先 `rm` 损坏的实例文件再物化；损坏的资源库对象（`verifyObject` 失败）先删除文件再通过下载器重新下载覆盖（`isUpToDate` 只按大小跳过，不删会被误跳过）。

## 7. Windows 符号链接与 readlink 的 `\\?\` 前缀；回退后“已满足”判断必须兼容

- **现象**：`SharedStrategy('symlink')` 在 Windows 上创建符号链接后 `isSatisfied` 返回 false。原因有二：① Windows `fs.readlink` 对绝对目标返回 `\\?\H:\...` 扩展路径前缀，直接 `path.resolve` 与源路径比较不相等；② 无权限创建符号链接时回退为硬链接，但原 `isSatisfied` 只认符号链接，导致每次校验都报 `not-materialized`、修复永远不收敛（即使实际上已是可用的硬链接）。
- **调查**：打印 `lstat/readlink` 结果并对比路径字符串；检查回退逻辑。
- **避坑**：`samePath` 去掉 `\\?\` / `\??\` 前缀、统一斜杠并在 Windows 下小写比较；`isSatisfied` 同时接受硬链接与指向源文件的符号链接（配置的 method 只决定创建时的优先顺序，失败自动回退另一种）。

## 8. Electron 主进程并发 IPC 触发重复初始化 → config.json 写入竞态

- **现象**：桌面端启动时偶发白屏/停在“Lumen Launcher 启动失败”：`ENOENT: no such file or directory, rename '...\config.json.tmp-8928' -> '...\config.json'`。
- **调查**：渲染进程挂载时 `Promise.all([app.info, config.get])` 并发进入主进程 `requireContext()`；此时 `ctx` 仍为 null，两次都执行 `LauncherContext.open()` → 两次 `loadConfig()`（文件不存在）→ 两次 `saveConfig()` 使用相同的临时文件名 `config.json.tmp-<pid>` → 第一个 rename 成功后第二个 rename 找不到临时文件。首次 E2E 偶然成功（时序不同），第二次必现。
- **避坑**：主进程缓存 `ctxPromise`（并发调用共享同一次初始化）；`saveConfig`、`ProfileStore.save` 等所有原子写的临时文件名统一带随机后缀（`*.tmp-<pid>-<random>`），rename 失败时清理临时文件并对 EEXIST/EPERM/EACCES 做删除后重试。

## 9. 工具链环境：Electron 二进制镜像与 pnpm 12 构建脚本白名单

- **现象**：`pnpm install` 报 `ERR_PNPM_IGNORED_BUILDS: Ignored build scripts: esbuild@0.28.2`；`electron` 的 postinstall 未执行导致 `packages/desktop/node_modules/electron/dist` 不存在；从 GitHub 直接下载 Electron 发布包超时（`github.com/electron/electron/releases/download/...` 20s 无响应，状态 000）。
- **调查**：pnpm 12 不再读取 `package.json` 的 `pnpm.onlyBuiltDependencies`，构建脚本白名单位于 `pnpm-workspace.yaml` 的 `allowBuilds: { esbuild: true, electron: true }`；npmmirror 的 Electron 镜像可用（`https://npmmirror.com/mirrors/electron/<ver>/electron-v<ver>-win32-x64.zip` 200）。
- **避坑**：仓库根 `.npmrc` 写入 `electron_mirror=https://npmmirror.com/mirrors/electron/`；若 postinstall 仍未执行，手动 `cd packages/desktop/node_modules/electron && ELECTRON_MIRROR=... node install.js`（已在 AGENTS.md 记录）。

## 10. 工具使用：Git Bash 的 `/tmp` 与 Windows 原生 Python 不互通

- **现象**：在 Git Bash 中 `curl -o /tmp/x.json` 后，用 Windows 原生 `python` 打开 `/tmp/x.json` 报 `FileNotFoundError`。
- **调查**：Git Bash 的 `/tmp` 映射到 `C:\Users\<user>\AppData\Local\Temp`，而 Windows Python 把 `/tmp` 当作当前盘符根目录下的 `\tmp`。
- **避坑**：脚本内传临时文件给原生程序时用 `cygpath -w` 或 `os.path.join(tempfile.gettempdir(), ...)`；或直接写在工作区临时目录。

## 11. 工具使用：Node 24 内置 fetch 与 rules 路径的取舍备忘

- **备忘**：Node 20+ 的 `fetch` 响应体 `body` 是可异步迭代的 Web ReadableStream，下载器可直接 `for await (const chunk of response.body)` 流式写盘并同步哈希；`AbortSignal` 在 Node 24 支持 `abort(reason)`，超时可分别用“等待响应超时”与“idle 超时”两个计时器（头到达后切换为 idle 计时并每块重置）。
- **测试**：`HttpClient`/`Downloader` 的 `fetchImpl` 可注入；集成测试通过按 pathname 重写到本地 `127.0.0.1` 测试服务器的 `FetchLike` 模拟整套外部 API，无需联网即可覆盖下载、重试、镜像回退、Mojang/Fabric/Modrinth 全链路。
