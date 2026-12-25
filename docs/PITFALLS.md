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

## 12. 第三方启动器的 Microsoft 登录必须自备 Azure Client ID

- **现象**：想图省事用旧的 Xbox Live 客户端 ID `00000000402b5328` 走 `https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode`，返回 401：`AADSTS700016: Application with identifier '00000000402b5328' was not found in the directory 'consumers'`。换成全零 GUID 返回 `AADSTS700038: ... is not a valid application identifier`。
- **调查**：现行 MSA 登录使用 Entra ID v2 设备码流程，应用必须是注册在含个人账户目录中的“公共客户端”（`allowPublicClient`/“允许公共客户端流”= 是），且 `offline_access`/`offline` 范围需要公开客户端；开源启动器（如 axiom-launcher）也明确声明不要复用其 Client ID。没有“内置通用 Client ID”可用。
- **避坑**：把 Client ID 做成用户配置（`config.auth.msClientId` 或环境变量 `LUMEN_MS_CLIENT_ID`），提供 `docs/MSA_LOGIN.md` 与界面内折叠步骤；错误映射的正则要同时覆盖 `AADSTS700016`、`AADSTS7000218`、`AADSTS700038`、`not a valid application identifier`、`invalid_client`、`unauthorized_client`、`not found in the directory`。请求范围使用 `XboxLive.signin offline_access`。

## 13. Xbox Live / XSTS / Minecraft 令牌链的请求格式与错误体

- **备忘**（均已在 mock 测试中校验请求体/请求头）：
  - XBL：`POST https://user.auth.xboxlive.com/user/authenticate`，体 `{Properties:{AuthMethod:'RPS', SiteName:'user.auth.xboxlive.com', RpsTicket:'d=' + msaAccessToken}, RelyingParty:'http://auth.xboxlive.com', TokenType:'JWT'}`，头 `x-xbl-contract-version: 1`、`Accept: application/json`；响应 `Token` 与 `DisplayClaims.xui[0].{uhs,xid}`。
  - XSTS：`POST https://xsts.auth.xboxlive.com/xsts/authorize`，体 `{Properties:{SandboxId:'RETAIL', UserTokens:[xblToken]}, RelyingParty:'rp://api.minecraftservices.com/', TokenType:'JWT'}`。失败时 HTTP 401 且**响应体含数字 `XErr`**（如 2148916233 无 Xbox 档案、2148916235 地区不可用、2148916236/6237 成人验证、2148916238 未成年需家庭组），必须读取响应体做中文提示而不是只报 401。
  - MC 登录：`POST https://api.minecraftservices.com/authentication/login_with_xbox`，体 `{identityToken: 'XBL3.0 x=' + uhs + ';' + xstsToken}` → `access_token`（约 24h）与 `expires_in`；随后 `GET /entitlements/mcstore` 与 `GET /minecraft/profile`（404 表示未购买或未创建档案）。
  - 设备码轮询：`authorization_pending` 继续等待、`slow_down` 把间隔 +5s、`expired_token`/`bad_verification_code` 提示过期、`authorization_declined` 提示取消；刷新 `invalid_grant`（或 AADSTS70000/70008/50173 等）映射为“凭据过期或被撤销，请重新登录”。
- **实现细节**：OAuth/Xbox 接口需要读取 4xx 响应体，`HttpClient` 为此新增 `requestRaw('GET'|'POST', url, body, opts)`：不重试、不改写镜像、返回 `{status, ok, data, text}`；超时与 `AbortSignal` 取消需统一映射（预取消返回 `MSA_CANCELLED` 而非底层 `CANCELLED`）。

## 14. 启动日志与 `--dry-run` 会泄露正版访问令牌

- **现象**：启动器把完整命令行写入 `logs/lumen-launch-*.log`（`[Lumen] 命令：...`），CLI `--dry-run` 也直接打印 `handle.command`。离线账号的 `--accessToken 0` 无所谓，但正版令牌一旦写入日志/被截图就是可冒用的凭据（有效期最长 24h）。
- **避坑**：新增 `redactCommand()` / `describeCommandForLog()`：把 `--accessToken`、`--session`、`--authAccessToken` 后的参数值替换为 `***`；日志、UI 日志与 CLI dry-run 打印一律走脱敏版本；`LaunchHandle.command` 仍保留真实值用于 spawn 与测试断言。`accounts.json` 只存令牌与公开身份，不存密码/手机号/邮箱；`.dev-data`、日志、E2E 产物均在 gitignore 中。

## 15. 主题 CSS 变量自引用 + 浅色主题强调文字对比度

- **现象**：实现多强调色时先用脚本写入新版 `:root { --accent: #35d07f; --accent-strong: #2bb96f; ... --accent-text: #c9ffe4; }`，随后又全局把 `#35d07f` 等十六进制替换成 `var(--accent)` 等 → `:root` 里出现 `--accent: var(--accent)` 循环引用，变量在计算时失效。结果：深色主题下主按钮（`linear-gradient(..., var(--accent-bright), var(--accent-strong))`）整条背景变成透明/黑色、开关轨道变黑、侧栏激活项失去强调色；而切换到显式写死字面量的 `[data-accent='blue']` 时又完全正常，容易误判为“只有默认色坏了”。另外浅色主题里 `--accent-text` 仍是深色主题的浅色值（#c9ffe4 等），导致浅色背景上选中的导航/页签文字几乎不可见。
- **避坑**：变量定义处必须保持字面量（先替换再写入 `:root`，或跳过定义行）；为浅色主题按强调色分别覆盖 `--accent-text` 为深色；语义色（--green-*/--red-* 等）不要再被 accent 的批量替换波及（`--green-bg` 恰好在替换范围内会被改成 accent 的 color-mix）。验证手段：E2E 分别截图深色与浅色两套主题目检，并检查 `--accent` 等变量在计算样式中确实有值。

## 16. 桌面端 renderer 不能引用 core 的运行时导出

- **现象/约束**：renderer 通过 Vite 打包到浏览器环境，只能从 `@lumen/core` 使用 `import type`；若导入 core 的运行时值（如主题/强调色常量表），Vite 会把 core 源码（牵连 `node:fs`/`node:crypto`）拉进浏览器包导致构建失败或运行异常。
- **避坑**：枚举/常量在 renderer 侧用字面量再声明一份（`THEME_OPTIONS`、`ACCENT_OPTIONS`），类型仍从 core 以 `import type` 共享；主进程通过 IPC 校验/持久化取值（`sanitizeConfig` 会纠正非法值）。

## 17. 数据目录迁移与链接：复制目录时的取舍

- **备忘**：迁移数据目录/资源库使用 `copyDirectory`：普通文件与硬链接按内容复制为独立副本；符号链接优先按原目标重建（若目标已随迁移失效，实例校验会发现“物化方式不符/缺失”，在下次启动前按当前策略重新物化，因此不会破坏可用性）；Windows 无权限创建符号链接时回退为复制目标内容。迁移后旧目录保留（不删除数据），`launcher-location.json` 指针写在 Electron `userData` 下，`LUMEN_DATA_DIR` 环境变量优先级最高（测试用 `LUMEN_USER_DATA_DIR` 覆盖 userData 以使数据目录切换可自动化）。

## 18. 自建 Azure 应用完成全部认证后仍被 `login_with_xbox` 以 403 拒绝：Client ID 白名单

- **现象**：用户用自己新注册的 Azure 公共客户端走设备码流程：设备码授权成功（Microsoft 页面提示“已登录到 XXX”）、Xbox Live `user/authenticate` 成功、XSTS `authorize` 成功，但 `POST https://api.minecraftservices.com/authentication/login_with_xbox` 返回 **HTTP 403**：`{"path":"/authentication/login_with_xbox","errorMessage":"Invalid app registration, see https://aka.ms/AppRegInfo for more information"}`。同一账号在 HMCL 中可以正常登录。
- **调查**：打开实时诊断日志逐步确认失败位置在最后一步；对照 HMCL 源码，scope（`XboxLive.signin offline_access`）、`RpsTicket: d=<token>`、XSTS RelyingParty 与 identityToken 格式一致；本机 Node fetch 直连各端点可达。查 `aka.ms/AppRegInfo` 与 Microsoft Q&A（2026-05 韩语帖、2026-07 英语帖、2026-08 含官方志愿者回复的帖子）：**Minecraft Services 对可调用其认证接口的 Entra Client ID 实行 allowlist，新注册应用默认不在名单中**，与 Entra 内的账户类型/公共客户端流/重定向 URI/API 权限无关。需要按 Minecraft 帮助文章（<https://help.minecraft.net/hc/en-us/articles/16254801392141>）提交应用审批表单（Microsoft Q&A 的 2026-08 获批案例给出了 `forms.cloud.microsoft` 表单链接，获批者收到 Mojang Enforcement 的邮件确认加入 allow list）；也有开发者被指引到 Xbox Developer / ID@Xbox 且审批不保证通过。HMCL/Prism 能用是因为它们早已获批的 Client ID。
- **避坑**：不要把“403 Invalid app registration”笼统归因于“账号没买游戏”或网络问题——应在 `loginWithXbox` 里单独识别（`status===403 && /invalid app registration/i`）并抛出专门错误 `MC_APP_NOT_ALLOWLISTED`，给出 `aka.ms/AppRegInfo` 与审批流程建议；文档明确说明申请路径、审批不保证、期间可用离线账号，并提醒不要复用其它启动器的 Client ID。同时桌面端需要把登录各阶段写入 `<数据目录>/logs/launcher.log`（此前是 silentLogger，导致用户侧失败无迹可查——这是本轮排障花费时间的主要原因）。

## 19. NeoForge 官方 Maven 不可达、`--mirror` 无效与 BMCLAPI 限流/`+` 号

- **现象**：本机访问 `https://maven.neoforged.net/releases/...` TCP 超时（curl -4/-6 均超时，DNS 能解析），NeoForge 元数据与安装器/依赖库都无法从官方下载。改装 BMCLAPI 镜像（`https://bmclapi2.bangbang93.com/maven/...`）后：
  1. 发现正确路径是 `/maven/<group>/...`，**不能**直接拼 `releases`（`/maven/releases/...` 返回 404）；`toBmclapiUrl` 对 `maven.neoforged.net` 需要去掉 `/releases/` 前缀。
  2. 安装器自带 `--mirror` 参数只改少量地址，内嵌 `version.json`/`install_profile.json` 里的库 URL 仍是 neoforged 官方地址，安装直接卡死/失败。
  3. 把安装器 jar 解包重写 JSON 中官方地址为 BMCLAPI 后，安装器仍随机报 “These libraries failed to download”：BMCLAPI 对同一 URL 会 302 到多个第三方镜像，部分镜像不可用（curl -L 最终 302 或超时），且同 IP 有短时限流（响应头 `X-RateLimit-Limit-short: 10`，触发时 HTTP 429）。
  4. 带 `+` 的版本号（如 `net.fabricmc:sponge-mixin:0.17.5+mixin.0.8.7`）在 BMCLAPI 路径中不编码时返回 302，编码为 `%2B` 才 200。
- **避坑**：
  - 重打包安装器（`createMirroredNeoForgeInstaller`）：解压 jar → 把 `version.json`/`install_profile.json` 中 `https://maven.neoforged.net/releases/` 替换为 `https://bmclapi2.bangbang93.com/maven/` → 对含镜像地址的行把 `+` 替换为 `%2B` → 重新 zip；解析安装器生成的版本 JSON 时 `normalizeNeoForgeUrls` 把镜像前缀还原为官方并把 `%2B` 还原为 `+`。
  - 不要依赖安装器自己下载库：**预下载（preseed）** —— 从镜像安装器的两个 JSON 中收集所有 `downloads.artifact`（**不要按 `net/` 前缀过滤**，org/com 组同样走 BMCLAPI），逐个用启动器的 `ResourceLibrary.ensureObject` 下载并校验入库 CAS（已有对象直接复用），再复制到 `<installDir>/libraries/<path>`；安装器校验到文件存在且校验和有效会跳过下载。下载失败时对 429/Too Many 做递增等待（10s→60s，最多 8 次），其它错误短退避；首次创建需下载几十个依赖库，可能耗时数分钟，失败后重试会复用 CAS 中已下好的库。
  - 排查安装器失败时先看其自身日志（`<serverDir>/<installer>.log` 或 launcher.log 的安装器输出），并直接 curl 镜像 URL 验证。

## 20. Forge 客户端 `net.minecraftforge:forge:...:client` 分类器 jar URL 为空且 Maven 404

- **现象**：Forge 安装器生成的 `versions/<mc>-forge-<ver>/<mc>-forge-<ver>.json` 中，52 个库几乎都带 artifact sha1 和 URL，但 `net.minecraftforge:forge:<mc>-<ver>:client` 的 `downloads.artifact.url` 是空字符串、Maven 上也没有该文件——它由安装器在本地 `libraries/net/minecraftforge/forge/<mc>-<ver>/` 下生成。原 `resolveLibraries` 会因无 URL 跳过或报错；保留该条目后，解析器入库阶段又只 `registerObject` 而没有把文件写进 CAS，导致 `profile install` 报 `LOADER_LIBRARY_MISSING`（加载器生成的依赖库在资源库中缺失）。
- **避坑**：`resolveLibraries` 对 `artifact.url === ''` 且有 sha1 的条目保留为 `{url:'', localArtifact:true}` 并进入 classpath；解析器对 loader 安装目录的 `libraries/` 文件逐个读入校验，**统一用 `addBuffer` 写入 CAS**（不能只 registerObject），回填 sha1/sha256/sha512/size；下载阶段对 `url` 为空的对象若 CAS 中存在则复用，否则给出重新解析的提示。修改后 Forge 解析→安装→dry-run 实测通过。

## 21. Fabric 服务端 `/server/jar` 已 404；改用 `fabric-installer` CLI

- **现象**：想复用客户端安装方式下载 `https://meta.fabricmc.net/v2/versions/loader/{mc}/{loader}/server/jar` 时返回 404；`net.fabricmc:fabric-server-launch` 也不在 Maven 中。
- **避坑**：下载官方 `net.fabricmc:fabric-installer`（`https://maven.fabricmc.net/net/fabricmc/fabric-installer/{ver}/fabric-installer-{ver}.jar` + `.sha1`，通过 `maven-metadata.xml` 取最新非预发布版本），用 `java -jar fabric-installer-<ver>.jar server -dir <serverDir> -mcversion <mc> -loader <loader> -downloadMinecraft` 安装；产物为 `fabric-server-launch.jar`（Main-Class `net.fabricmc.loader.impl.launch.server.FabricServerLauncher`，Class-Path 指向 `libraries/`）、`server.jar` 与 `libraries/`。启动命令 `java -Xms.. -Xmx.. -jar fabric-server-launch.jar nogui`。BMCLAPI 不镜像 fabric-installer，需允许回退官方 Fabric Maven。

## 22. 资源包格式表数据源：raw.githubusercontent 不稳定，改用 jsDelivr

- **现象**：需要 MC 版本 → 资源包 `pack_format` 的映射（1.20.1→15、1.21.8→64、1.21.11→75、26.4.1→104 等）。`raw.githubusercontent.com` 请求常失败/超时，且离线时要能把检查跑通。
- **避坑**：内置一份由 `misode/mcmeta` 数据集整理的 `packages/core/src/importer/data/pack-formats.json`（479 条，随包发布，保证离线可用）；联网刷新走 jsDelivr：`https://cdn.jsdelivr.net/gh/misode/mcmeta@summary/versions/data.min.json`，结果缓存到 `<数据目录>/meta/pack_formats.json`；检查资源包时解析 `pack.mcmeta` 的 `pack_format` / `supported_formats`（数字、`[min,max]`、`{min_inclusive,max_inclusive}`）/ `min_format` / `max_format`（可能为 `[major,minor]`）。

## 23. 服务端目录、删除与模组的边界约定

- **约定**：服务端实例在 `<数据目录>/servers/<id>`，与客户端 `instances/` 严格分离；`server.json` 使用 `formatVersion: 2`（`launch` 描述 jar 或 args 启动方式、`loaderVersion`、`mods/lockedMods`），读取旧 v1 文件时自动补齐默认值。
- **删除**：`deleteServer(id, {confirmed:true})` 只递归删除 `servers/<id>`，**不触碰** `library/objects`（共享对象由引用计数展示、不自动删除）；未显式确认时抛 `DELETE_CONFIRMATION_REQUIRED`。UI 用 ConfirmDialog 展示将被删除的完整目录；CLI 需 `--yes`。
- **服务端模组**：Fabric/Forge/NeoForge 才允许添加（Paper/Purpur/Vanilla 抛 `SERVER_NO_MODS` 并提示插件/改用模组型服务端）；需求解析复用 `ProfileResolver.resolveModRequirements`；文件入库 CAS 后复制到 `<serverDir>/mods/`（不是链接）；移除/变更模组时只删除**之前 lockedMods 中记录、现在不再需要**的文件名（经 `path.basename` 校验），绝不清空整个 mods/，以免误删用户手动放入的 jar；本地导入先检查版本/加载器，不兼容必须显式 `force`。
- **启动提示**：jar 型 `java ... -jar <jar> nogui`；Forge/NeoForge 的参数文件启动型使用 `java ... @user_jvm_args.txt @libraries/.../win_args.txt|unix_args.txt nogui`（Windows 用 win_args，其它平台用 unix_args）。服务端进程启动/控制仍未实现。

## 24. 本地导入检查的语义细节（强制导入）

- **现象/约束**：用户希望导入本地模组/资源包时做版本检查，不匹配时可强制导入、启动时若真不匹配由游戏报错。
- **避坑**：
  - Fabric 的 `depends.fabricloader` 也属于版本检查的一部分（最初只检查了 `depends.minecraft`，导致加载器版本不匹配仍被判定兼容；已补充 semver 范围检查，未声明约束时跳过并提示）。
  - Forge/NeoForge 的 `versionRange` 是 Maven 范围语法：`[a,b)`、`(a,b)`、`[a,)`、多段逗号表示 OR；**没有括号的范围（如 `1.2.3`）是 Maven 软约束，按通过处理**（不能按精确版本拒绝，否则大量模组误报）。根据 `mods.toml` 中是否依赖 `forge`/`neoforge` 判定加载器家族；两者都没有时按 `['forge','neoforge']` 通用并加提示；`neoforge.mods.toml` 直接视为 NeoForge。
  - 旧版 `mcmod.info` 的 `mcversion` 为精确比较；新格式 `fabric.mod.json` 的 `minecraft` 约束若缺失则跳过并提示（不算不兼容）。
  - 无法识别的 jar/zip（没有 `fabric.mod.json` / `quilt.mod.json` / `mods.toml` / `neoforge.mods.toml` / `mcmod.info` / `pack.mcmeta`）按不兼容处理并给出原因，避免把任意文件当作模组导入。
  - 强制导入不修改兼容性结论，只在 `local` 元数据中记录 `allowIncompatible: true` 与 `reasons`；启动时启动器在日志/UI 输出警告，但不会阻止启动；真正是否崩溃由游戏/加载器决定。资源包不受“原版配置不能添加模组”的限制；模组在 vanilla 配置下直接拒绝（`LOADER_REQUIRED`）。
  - 本地条目 `source:'local'`、`project:'local:<modId|baseName>'`、`pinnedVersionId=sha1`，同一 modId 再次导入会被重复检查拦截（`DUPLICATE_REQUIREMENT`）；需先移除旧条目。本地条目在 UI 中隐藏远端“手动覆盖”按钮。
## 25. 模组适用侧（client/server/both/unknown）：元数据来源有限、旧资源库对象缺字段

- **背景/需求**：有些模组仅客户端、有些仅服务端、有些双端，需要在资源库中标注（含“未知”），并用于导入时提示/拒绝。
- **机制与限制**：
  - Fabric 的 `fabric.mod.json` 有标准 `environment` 字段：`client` / `server` / `*`（缺失按 `*` 双端处理）；Quilt 的 `quilt.mod.json` 可能在 `minecraft.environment` 或 `environment`；旧版 `mcmod.info` 偶有 `clientSideOnly` / `serverSideOnly` 布尔字段。
  - **Forge / NeoForge 的 `mods.toml` / `neoforge.mods.toml` 没有模组级适用侧字段**：`[[dependencies.*]]` 里的 `side="CLIENT"/"SERVER"` 是该依赖项的要求侧，不代表模组自身；不要用它推断模组侧（早期误以为可推断会大量标错）。因此本地/未知来源的 Forge/NeoForge 模组只能标 `unknown`。
  - Modrinth API 项目对象带 `client_side` / `server_side`（`required` / `optional` / `unsupported`）：两侧都支持（required 或 optional）→ `both`；仅一侧支持 → `client` / `server`；两侧都 unsupported 或缺失 → `unknown`。解析 Modrinth 模组时把该侧写入锁文件 `LockedModFile.side`，安装登记资源库对象时带入。
  - 旧版本入库的模组对象没有 `side/modId/version/format`。`LibraryObjectMeta` 扩展后，`registerObject` 的合并逻辑必须“仅在有定义时覆盖”，否则安装器后续以 `{name, source, url}` 等再次登记时会把已有 side 覆盖成 `undefined`（JSON 保存后字段消失）。
  - 旧对象补全：`listLibraryFiles` / 资源库检查/导入时对缺少 `side` 的模组对象读取字节做 `inspectImportMetadata`（不做兼容性检查），补全并持久化；即使识别不了也写入 `side: 'unknown'` 作为哨兵，避免每次打开资源库都重复读取大 jar。
- **避坑**：`inspectImportMetadata` 与带目标的 `inspectImportBytes` 共用解析逻辑，`target=null` 时跳过约束检查并设 `compatible=true, checkSkipped=true`；`checkModSide` 仅依据模组自身侧（`ImportTarget.environment` 默认 `client`），当仅客户端模组用于服务端或仅服务端模组用于客户端时追加不兼容原因（可强制导入）；Fabric 的 `environment` 缺失/无效按双端（`*`），不要误判为未知；资源包不写 side。

## 26. 从资源库导入：主键哈希不一致、对象名是标题而非文件名

- **背景/需求**：希望直接从内容寻址资源库选择已保存/已下载的模组或资源包导入到 Profile / 服务端，而不是只能联网搜索或重新选本地文件。
- **踩坑点**：
  1. **本地条目以 SHA1 为主键**：`Requirement.local` 的 `sha1`/`pinnedVersionId` 在安装时按 SHA1 找 CAS 对象。但资源库对象可能是以 SHA256/SHA512 为键入库的（`meta.hash` 不一定是 SHA1）。直接构造本地条目会安装失败（`LOCAL_FILE_MISSING`）。导入时用检查结果里的 `inspection.sha1` 检查 `library.hasObject(sha1, bytes.length)`，不存在则 `addBuffer(bytes, {kind, name, source: meta.source ?? 'library', side/modId/version/format})` 补写一份 SHA1 对象（内容相同，多一份键；不删除旧对象）。
  2. **资源库对象的 `name` 不一定是文件名**：远程模组在 `buildExpectedFiles` 中登记 `label = mod.title`（如 `Sodium`），而本地导入登记的是文件名。若直接把标题当 `filename`，模组会以无扩展名/非法字符的文件名物化。`pickLibraryFileName(meta, inspection)` 规则：`meta.name` 已以 `.jar/.zip/.mcpack` 结尾则取 basename；资源包 → `sanitize(name).zip`；模组优先 `sanitize(modId)-version.jar`，其次 `modId.jar`、`title.jar`、`hash.jar`；目录分隔符/`..`/非法字符做清洗。
  3. **类型必须匹配**：资源库对象 `kind` 必须等于请求的 `mod` / `resourcepack`，否则 `LIBRARY_KIND_MISMATCH`；对象缺失 `LIBRARY_OBJECT_NOT_FOUND`；文件不在磁盘 `LIBRARY_OBJECT_MISSING`（提示重建索引或重新导入），都不自动删除对象。
  4. **服务端与 Profile 共用检查**：`ServerManager` 侧 target 必须带 `environment:'server'`（否则仅客户端模组不会触发侧不匹配）；两个入口最终都走 `source:'local'` 条目和 `addRequirement`/`addServerMod`，保持强制导入语义一致（不兼容默认拒绝，`force` 才允许且记录 `allowIncompatible` 与 `reasons`）。
- **避坑**：`library.importFile` 自动识别模组（先）或资源包（后），两者都不识别抛 `IMPORT_UNRECOGNIZED` 并列出所需元数据文件；资源库列表只读本地 `index.json`（模组缺 side 才读对象字节），不联网；UI 弹窗每次打开重新拉取 `library.files`。

## 27. 资源库导入的文件名与适用侧显示（UI 小节）

- **经验**：资源库页面与选择器需要同时展示“对象名”（可能是标题）与 `modId @ version`/适用侧徽标；侧徽标颜色约定：仅客户端=blue、仅服务端=purple、双端=green、未知=default，与 `modSideLabel` 中文标签一致。选择器空库提示要引导用户先到资源库页导入本地文件（`library.importFile`）或通过配置/服务端的本地导入完成首次入库，之后即可复用；配置为原版时“从资源库导入模组”仍禁用但资源包可用。
- **测试注意**：全新 E2E 数据目录中库为空，可在新建配置后打开资源库选择弹窗验证 `library.files` IPC 与空态提示；原生文件对话框无法用 Playwright 自动操作，`library.importFile`/`profile import-library`/`server import-library-mod` 的完整流程由单元测试与 CLI 真实运行覆盖。
## 28. 服务端进程管理：EULA、端口、启动命令、优雅停止与退出清理

- **机制/约定**：
  - `ServerRunner` 启动前依次检查：EULA 必须为 `accepted`（`eula=false`/缺失直接 `EULA_CONFIRMATION_REQUIRED`，启动器不代同意）、端口可绑定（`0.0.0.0` 探测，`SERVER_PORT_IN_USE` 带修改 `server.properties` 的建议）、启动文件存在（jar 或 Forge/NeoForge args 文件；缺失 `SERVER_FILES_MISSING`）。Java 通过 `JavaService.ensureJava({required:{majorVersion: server.javaMajor ?? 21}, autoDownload:true})` 选择。
  - 启动命令：jar 型 `java -Xms.. -Xmx.. -jar <jarFile> nogui`；Forge/NeoForge `java -Xms.. -Xmx.. @user_jvm_args.txt @<win/unix_args.txt> nogui`（`user_jvm_args.txt` 存在才加）。进程 cwd 必须是服务端目录，stdin/stdout/stderr 全 pipe（`windowsHide:true`），否则无法发送 `stop` 也无法捕获日志。
  - 就绪判断：读取 stdout/stderr 行，匹配 `Done (...)!` 才把状态从 `starting` 改为 `running`；在就绪前退出（非 stop 请求）记为 `failed` 并保存 `error`/`exitCode`。同时检测 `FAILED TO BIND TO PORT`。日志行去 ANSI，保留最近 300 行到状态（供 UI 刷新后恢复），并写入 `<serverDir>/logs/lumen-server-<timestamp>.log`。
  - 优雅停止：向 stdin 写 `stop\n`，等待 `exit`（默认 20s），超时后 `child.kill()`；`force:true` 直接 kill。`stop` 必须幂等处理进程已退出的情况，不要依赖 `kill()` 一定触发 exit 事件（测试用假子进程模拟）。Electron `before-quit` 需要 `event.preventDefault()` + 异步 `stopAllServers({timeoutMs:5000})` 然后 `app.quit()`，否则退出会遗留 Java 孤儿进程；数据目录切换与删除服务端在运行中时必须拒绝（`DATA_DIR_BUSY`/`SERVER_RUNNING`）。
  - 真实 Fabric 26.4.1 服务端启动日志：`Starting Minecraft server on *:25565` → `Done (2.385s)! For help, type "help"`，`stopServer` 后 exitCode 0。

## 29. 服务端端口分配与自动避让（原问题记录）

- **旧行为**：`SERVER_PROPERTIES_TEMPLATE` 固定 `server-port=25565`，每个新实例都写 25565，**不会自动避让**；多实例同时运行会端口冲突（第二个启动报 bind 失败）。
- **新机制**：`packages/core/src/server/ports.ts`：
  - `parseServerPort`（正则解析 `server-port`，非法/缺失回退 25565）、`parseServerProperty`、`setServerPort`（只替换/追加该行）。
  - `probePortAvailable(port)` 用 `net.createServer().listen({port, host:'0.0.0.0', exclusive:true})` 判断；`allocateServerPort(usedPorts, isAvailable)` 从 25565 递增，跳过已有服务端实例 `server.properties` 中的端口（`ServerManager.create` 先 `list()` 读取）与系统不可绑定的端口。
  - `ServerDetails` 新增 `port`/`levelName`（从 `server.properties` 解析）；`create` 写模板时 `setServerPort(SERVER_PROPERTIES_TEMPLATE, allocatedPort)`。测试必须通过 `ServerManagerOptions.isPortAvailable` 注入假探测，否则本机 25565 被占用会导致预期端口不确定。
  - 启动前再次探测端口；被外部程序或手动改成同端口的另一实例占用时拒绝启动并报 `SERVER_PORT_IN_USE`（不会自动修改已有 `server.properties`，避免运行中的配置被静默更改）。手动修改过的端口在下次创建实例时会被尊重并避让。

## 30. 从配置导入服务端：过滤客户端内容与强制保留的边界

- **过滤依据**：只处理 `profile.mods`（不含锁文件里的自动依赖，服务端 `addServerMod` 会重新解析依赖）；侧面判定顺序 `req.local.side → 锁文件 LockedModFile.side（Modrinth）→ 读取资源库 CAS 中本地文件 `inspectImportMetadata` → unknown`。`side === 'client'` 的模组默认过滤；`resourcepacks` 一律不导入（服务端不加载客户端资源包）。
- **forceKeep**：匹配 project / projectId / `source:project` / title / 本地 modId（大小写不敏感）；被强制保留的本地条目复制 `local` 并写入 `allowIncompatible: true` 与原因；远程模组（Modrinth/CurseForge）没有该标记字段，仍按服务端解析添加（是否在服务端报错由加载器/服务端决定）。
- **顺序与失败处理**：先 `createServer`（保留 MC 版本、loader 类型/版本，服务端类型与 loader 同名映射；自动分配端口）再逐个 `addServerMod`；单个模组失败收集到 `failedMods` 不中断，也不会回滚服务端。结果包含 `importedMods/forcedKeptMods/skippedClientMods/skippedResourcepacks/failedMods`。UI 中仅客户端模组提供“强制保留”复选框（发送 `source:projectId/project` 键）。
- **测试技巧**：`importProfileToServer` 在单测中可临时替换 context 实例上的 `createServer/addServerMod/getServer` 方法（无需网络/安装器）验证过滤与标记；真实 CLI 验证则跑 Fabric 安装器并启动到 `Done`。

## 31. 资源库世界：只记录路径引用，导入由目标发起复制

- **设计**：世界目录可能很大，绝不能在扫描或入库时哈希/复制文件。`WorldStore` 把记录写入 `<libraryRoot>/worlds.json`（随资源库目录移动；库目录迁移时 `copyDirectory` 会一并复制 `worlds.json`）；记录来源描述（`sourceKind`/`sourceId`/`relativePath`）而非依赖绝对路径；`lastPath` 仅展示/排查，导入时始终用 Profile 当前实例目录（含自定义 `instanceDir`）或服务端目录重新解析路径。
- **扫描**：Profile 的 `saves/*`（仅含 `level.dat` 的目录）与服务端的 `<level-name>` 目录（由 `ServerDetails.levelName` 解析，默认 `world`）。`id = w_<sha1(kind:id:relativePath)前12位>`；重复扫描 `upsert` 更新 `scannedAt`，来源消失的记录保留并显示不可用；`removeWorld` 只删记录不删文件。复制到新位置后再次扫描会出现新的路径记录（同一世界内容多条记录）——这是路径引用的预期行为。
- **导入安全**：必须检查来源可用与 `level.dat`；比较来源与目标的解析路径（Windows 大小写不敏感）拒绝 `WORLD_SAME_LOCATION`；目标已存在默认拒绝 `WORLD_TARGET_EXISTS`，仅显式 `overwrite` 才先 `rm -rf` 目标目录（目录名经 `sanitizeWorldFolderName` 清洗，禁止路径分隔符/`..`）；来源配置游戏运行中或来源/目标服务端运行中拒绝（`GAME_RUNNING`/`SERVER_RUNNING`），避免复制写入中的存档；复制使用 `copyDirectory`（保留链接重建/回退逻辑），进度只有已复制字节数（未预扫描总大小，不为了大小扫描大目录）。
## 32. “从配置导入服务端”全部显示未知：前端不应重复实现适用侧解析；逐模组保留开关的键匹配

- **现象**：资源库页面能正确显示 Sodium=仅客户端等适用侧，导入后服务端模组也能正确解析，但“从配置导入服务端”对话框里所有模组显示“未知”。
- **原因**：对话框（渲染进程）只用 `req.local?.side ?? profile.locked.mods[].side` 判定；旧 Profile/旧锁文件在 v0.5.0 之前解析或不含 `side` 字段时全部落空。资源库页面则会对模组对象做元数据补全（读取文件/索引元数据），后端导入时 `resolveRequirementSide` 还会读取 CAS 文件并重新解析（Modrinth 解析会拿到项目侧信息），因此两边不一致。
- **修复/避坑**：
  - 适用侧解析必须有**唯一后端入口** `LauncherContext.resolveRequirementSide(profile, req, cache)`，并暴露 `getProfileModSides(profileId)`（IPC `profiles.modSides`）。解析顺序：`local.side` → 锁文件 `LockedModFile.side` → 资源库索引元数据（本地 `req.local.sha1` / 锁定文件 `locked.sha1` 的 `side`）→ 读取资源库对象字节 `inspectImportMetadata` → Modrinth 项目 `client_side`/`server_side`（按项目 key 缓存，避免重复请求；离线/失败按未知）。对话框加载/切换配置时异步取 `sides` 数组（顺序对应 `profile.mods`），加载期间显示 Spinner，失败回退锁文件/本地元数据并给出提示。
  - 逐模组“是-否滑块”的选择通过 `keepMods` / `excludeMods`（匹配候选必须同时包含 `project`、`projectId`、`source:project`、`source:projectId`、`title`、`local.modId`，大小写不敏感）传给后端；UI 生成的键是 `${source}:${projectId ?? project}`，旧后端候选漏了 `${source}:${projectId}`，会导致带 projectId 的远端模组开关无效——已补齐并在单测中覆盖。语义：仅客户端模组未被选中保留 → `skippedClientMods`；选中保留 → `forcedKeptMods`（本地条目写 `allowIncompatible` 与原因）；非客户端被手动关闭 → `excludedMods`；`keepMods/forceKeep` 优先于 `excludeMods`。
  - 自定义开关的 `<input type="checkbox">` 为了样式用 `position:absolute; opacity:0; width:0; height:0` 隐藏：Playwright `waitForSelector` 默认等待 visible 会超时（报 locator resolved to hidden），应使用 `{ state: 'attached' }` 并点击包裹的 `.yesno-switch` label（点击 label 切换 checkbox）。同时补充 `input:focus-visible + .yesno-track` 焦点样式与 `input:disabled + .yesno-track` 禁用样式。
## 33. 世界并入资源库类型下拉框：不要塞进 CAS entries，也不要再在底部追加独立卡片

- **做法**：资源库页 `kindFilter` 新增特殊值 `world`（下拉项“世界”）；`filtered` 只对 `stats.entries`（CAS 对象）生效，`kindFilter === 'world'` 时主卡片内条件渲染 `WorldsPanel`（替代原底部 `<WorldsSection />` 卡片）。世界记录与备份分别是 `library/worlds.json` 与 `library/world-backups/index.json` 的独立数据结构，不属于 `LibraryStats.entries`（不能用对象表渲染）；共用搜索框 `query` 分别过滤世界/备份（名称、来源、种子、MC、路径），隐藏“仅多个 Profile 使用 / 仅校验异常”等对象专属筛选项。E2E 中通过 `selectOption('[data-testid="library-kind-filter"]','world')` 后等待 `worlds-panel` 验证。
- **注意**：`kindFilter === 'world'` 时 `filtered.length === 0` 的“没有符合条件的资源对象”分支不能抢先渲染，必须在主卡片内容处先判断 `world` 分支。

## 34. level.dat 种子解析：gzip NBT、现代字段位置与 64 位整数精度

- **机制**：`level.dat` 是 gzip 压缩的 NBT（少数工具可能写未压缩 NBT）。旧版本种子在 `Data.Seed`（TAG_Long），**1.16+ 世界种子移到 `Data.WorldGenSettings.seed`（小写 `seed`）**，需要两者回退查找；种子为 64 位有符号整数，`Number` 会丢精度，必须 `readBigInt64BE` 后 `.toString()` 存为字符串展示/保存。
- **实现**（`library/worldNbt.ts`）：`parseLevelDat` 先尝试 `zlib.gunzipSync`，失败按原始 NBT 解析；通用 NBT payload 读取器支持 Byte/Short/Int/Long/Float/Double/String/List/Compound，ByteArray/IntArray/LongArray 直接跳过；所有读取做越界/深度（256）/列表长度检查；Compound 用 `Object.create(null)` 并忽略 `__proto__` 等键名；任何异常返回 `{seed:null}`，扫描/备份继续。`readLevelDatInfo(worldDir)` 读取 `<world>/level.dat`，缺失时返回 `seed:null`（老记录在 `resolveWorldView` 中即时读取但直到重新扫描才持久化）。
- **测试小坑**：构造 NBT 测试数据时 `Buffer.concat([header, ...nbtCompound(...), tail])` 会把 Buffer 展开成字节（`Received type number (10)`）——应直接传 Buffer 本身；`nbtCompound` 已包含类型+名字头与结束字节 0。

## 35. 世界备份的存储边界、运行中确认与元数据

- **存储**：`WorldBackupStore` 把副本放 `<libraryRoot>/world-backups/<id>/world/`，索引在 `<libraryRoot>/world-backups/index.json`（`WorldBackupRecord[]`，按 createdAt 倒序）。不复用 CAS `objects/`：备份是大体积完整未压缩副本，不进 `library/index.json`（因此不参与引用计数、对象统计与 `rebuildIndex` 的清理/校验）；但放在 library 根下使其随资源库目录迁移一起复制（`switchLibraryDir({migrate:true})` 的 `copyDirectory` 会包含 `world-backups/`）。备份 ID 用时间戳+随机后缀 `wb_<UTC时间>_<hex>`，若目录已存在则重新生成。
- **运行中保护**：`resolveWorldView` 计算 `sourceRunning`（profile 来源看 `gameLauncher.isRunning`，server 来源看 `serverRunner.isRunning`）。`createWorldBackup` 默认在运行中抛 `WORLD_SOURCE_RUNNING`（message + suggestion 说明可能不完整/损坏），**只有显式 `allowRunning:true` 才继续并在记录标记 `forcedWhileRunning`**；UI 在 `sourceRunning` 时展示风险横幅+必选勾选框，后端若返回该错误也切换为确认态；CLI 需 `--force-running`。注意外部启动的游戏/服务端无法感知，只覆盖启动器托管进程。
- **元数据**：体积/文件数来自 `copyDirectory` 返回的 `bytes/files`（不用额外遍历目录）；种子在复制完成后从备份副本的 `level.dat` 读取；失败清理半成品备份目录。恢复/导入复用 `copyWorldFolder`（同位置/目标存在默认拒绝/`overwrite` 才删除/目标运行中拒绝/进度）；删除备份仅 `rm` 备份目录并移除索引记录，原始世界不受影响。
## 36. 世界种子显示“未知”：先确认 level.dat 是否真的含种子字段，再支持手动种子

- **现象**：世界扫描与备份弹窗提示“无法读取 level.dat 种子”，但文件存在且非空。
- **调查**：检查用户提供的 `level.dat`：476 字节 gzip 压缩 NBT，解压 611 字节；`Data` 复合标签包含 `difficulty_settings`、`hardcore`、`spawn`、`Player` 相关字段、`DataPacks`、`LevelName`、`Version{Id,Name,Series,Snapshot}` 等，但**全文没有 `Seed` / `WorldGenSettings` 字段，也没有任何大小写含 `seed` 的键**。说明不是 gzip/NBT 解析失败，而是该 `level.dat` 本身未保存种子（精简/被剥离的世界数据）；`parseLevelDat` 正确返回 `seed: null`。验证时不要在仓库/文档/日志中记录该文件内的 `singleplayer_uuid` 等个人标识，也不要提交用户的世界文件作为测试夹具；测试用自造的最小 NBT 复现即可。
- **手动种子实现约定**：
  - `WorldRecord.manualSeed?: string` 优先于自动读取的 `seed`；`WorldView.seed` 返回生效种子；`scanWorlds` 通过 `WorldStore.upsert` 的合并（`{...existing, ...record}`）自然保留 `manualSeed`（扫描记录不含该键），不要在新记录构造时写入 `manualSeed: undefined` 把旧值覆盖掉。
  - `normalizeManualSeed`: 仅接受 64 位有符号整数（`^[+-]?\d{1,20}$` + `BigInt` 范围 `-2^63..2^63-1`），规范化返回 `BigInt.toString()`；拒绝空/文本/小数/越界并抛 `WORLD_SEED_INVALID`。文本种子不在此转换。
  - `WorldStore.setManualSeed(id, null)` 要 `delete record.manualSeed` 而不是设为 undefined（JSON 持久化更干净）；`createWorldBackup` 若带 `manualSeed` 选项，先校验并保存到世界记录，再备份；备份记录的 `seed` 优先手动种子并设 `seedManual: true`，否则读取备份副本 `level.dat`。`WorldBackupOptions.manualSeed` 仅空白不触发校验/保存。
  - UI：世界种子列显示手动徽标与“设置种子…”按钮（种子未知时按钮文案“手动设置种子…”），设置弹窗支持清除手动种子；备份弹窗在种子缺失时提供可选的手动种子输入并在备份请求中携带，非法种子由后端返回可读错误；备份表格对手动种子显示“手动”徽标。
## 37. 版本匹配过严（26.4 vs 26.4.1）与“任意版本强制手动覆盖”

- **现象**：添加 Modrinth 模组 `GugleCarpetAddition (gca)` 时提示“没有适用于 Minecraft 26.4.1 + fabric 的版本”，但其 `v2.12.11+build.107` 声明支持 `26.4`（与 26.4.1 同大版本族）；资源包 `protect-my-eyes` 只声明到 26.3，在 26.4.1 下手动覆盖列表中不匹配版本被禁用无法选择。
- **根因与修复**：
  1. **客户端过滤过严 + 服务端查询过严**：`ModrinthClient.listVersions(project, {mcVersion, loader})` 会向 API 传 `game_versions=[mcVersion]`（精确匹配），`CurseForgeClient.listFiles({gameVersion})` 同样精确过滤——如果只改客户端 `filterVersionsForProfile`，26.4 的版本根本不会被返回。修复：自动解析调用 `listVersions(project.id, {signal})` / `listFiles(mod.id, {modLoaderType, pageSize:50})` 不带版本查询参数，统一由客户端 `gameVersionMatch` / `versionProfileMatch` 过滤；诊断分支本来就会再取全部版本，无需再改请求。
  2. **大版本族规则**：`majorVersionFamily` 取版本号前两段数字（`26.4.1`/`26.4` → `26.4`；`1.21.11` → `1.21`；`1.20.1` → `1.20`）；`gameVersionMatch` 先精确（`exact`）再同族（`major`）否则 `none`。`selectVersionForProfile` 必须在匹配集里**先挑精确匹配的最新版本**，没有精确匹配才回退到同族最新版本，避免同族旧/新版本抢占精确版本。资源包不要求加载器但仍使用同一游戏版本规则（因此 26.3 不会被 26.4.1 自动选中）。
  3. **手动覆盖（pinned）不再硬拒绝**：`resolveModrinth` / `resolveCurseForge` 的 pinned 分支删除“不支持 Minecraft / 不支持加载器”抛错，只保留项目归属校验（`projectId` 一致）与原版配置禁止模组的校验；计算 `forceReasons`（仅当 `gameVersionMatch === 'none'` 或模组加载器未声明匹配；同大版本族不记入）并写入 `LockedModFile.forceReasons`。`GameLauncher` 与服务端 `ServerRunner` 在启动日志输出警告（不阻止启动）；`profile.locked` 透传存储不需要额外规范化。
  4. **版本列表 DTO 与 UI**：`ProjectVersionOption` 新增 `matchLevel`/`loaderMatch`，`listProjectVersions` 对 Modrinth 用 `versionProfileMatch`、对 CurseForge 不再传 `gameVersion` 并按 `gameVersionMatch` 计算标记；UI 单选框不能再用 `disabled={!v.matchesProfile}`（之前 `version-option.disabled` 也设置 `cursor:not-allowed`），改为仅 `disabled={busy}` 并用 `mismatch-option` 虚线样式；徽标区分“精确匹配 / 大版本兼容 / 游戏版本不匹配（仍可强制选择）/ 加载器不匹配（仍可强制选择）”；需求行显示“强制覆盖（不匹配）”徽标与 `forceReasons` 文本。
- **测试提示**：手动固定的 Modrinth 版本解析会调用 `/v2/version/<id>`；在 mock 集成测试中新增可被 pinned 的版本时，必须同时注册该 `getVersion` 路由（否则 404）。验证真实 API 时用 `.dev-data` 并清理条目：gca 自动选择 `v2.12.11+build.107` 且依赖 Carpet 会被自动解析；`protect-my-eyes` 自动仍应报同类错误，然后以 `--version-id XxXHXHXa` 手动固定并检查锁文件 `forceReasons` 与 dry-run 警告。

## 38. 服务端配置编辑：运行中禁止写入、校验原子性、内存配置与启动命令一致

- **字段与存储**：`serverConfig.ts` 定义 `ServerPropertiesConfig`（port/motd/onlineMode/maxPlayers/viewDistance/simulationDistance/difficulty/gamemode/pvp/whiteList/enforceWhitelist/allowFlight/enableCommandBlock/spawnProtection/levelName）与 `ServerJavaConfig`；属性保存在 `server.properties`（通用 `setServerProperty` 用 `^\\s*key\\s*=.*$` 替换首行、不存在则追加，保留 `level-type` 等未编辑键），内存保存在 `server.json` 的 `java: {minMemoryMb, maxMemoryMb}`；旧实例无 `java` 时 `effectiveServerJavaConfig(instance.java, instance.javaMajor)` 给默认值（min 512，max `javaMajor>=25 ? 4096 : 2048`）。`ServerDetails` 新增 `properties` 与 `java`（生效值），`port`/`levelName` 继续从 `properties` 派生以兼容旧调用。
- **原子性**：`updateServerConfig` 必须先用 `applyServerPropertiesPatch` 生成并校验新文本、用 `applyServerJavaPatch` 校验并合并内存配置（包括最小≤最大、整数范围），**两者都通过后**再写 `server.properties`（仅内容变化时临时文件+rename）与 `server.json`。任一非法（含“属性合法但内存非法”的混合补丁）抛 `SERVER_CONFIG_INVALID`，不能出现只写了一半的状态。MOTD 禁止换行与空值/超 200 字符；端口/人数/距离等按 Minecraft 合理范围校验。
- **运行中禁止修改**：`LauncherContext.updateServerConfig` 检测 `serverRunner.isRunning(id)` 抛 `SERVER_RUNNING`——运行中的 Minecraft 服务端在停止时可能重写 `server.properties`，且内存/端口等只有重启生效；桌面端弹窗在运行中显示警告并禁用保存，CLI/后端同样返回可读错误。
- **启动命令一致性（曾漏掉的点）**：`ServerRunner.start` 读取 `details.java` 作为 `-Xms/-Xmx`（显式 `--memory` 仅覆盖最大内存，min 取 `min(configMin, max)`）；`launchHint(details)` 不传 memoryMb 时使用保存配置。CLI `server accept-eula` 之前调用 `launchHint(details, javaMajor>=25 ? 4096 : 2048)` 导致保存的 2560MB 被显示成 4096MB——已改为 `launchHint(details)`。Forge/NeoForge 命令行同时有 `-Xms/-Xmx` 与 `@user_jvm_args.txt`，若文件内自设 `-Xmx` 会覆盖前者（UI 已提示）。
- **不改 level-name**：`EditableServerProperties` 排除 `levelName`，避免在界面误改世界目录导致看起来“世界丢失”；`level-name` 仍只读展示。端口修改不做跨实例冲突检查（启动前端口探测负责报 `SERVER_PORT_IN_USE`）。

## 39. 桌面端中英文切换：保留中文源文本作为词条的 DOM 翻译方案与坑

- **方案**：渲染层 6000+ 行中文界面若逐处改 `t('key')` 工作量巨大，采用“中文源文本保留在 JSX/TS 中作为词条键 + 运行时 DOM 翻译”：`shared/i18nText.ts` 通过最长匹配的片段词条表（`i18n-en.json`，约 1050 条，含从 AST 提取的模板准静态片段、人工补齐/术语归一化）把文本与属性（`placeholder/title/aria-label/alt`）翻译为英文；`renderer/i18n.ts` 在英文模式遍历 DOM 并监听 `MutationObserver`（childList/characterData/attributes）翻译 React 后续更新；中文模式恢复原文。默认 `config.language = 'en'`，设置页 `LanguageCard` 切换后立即 `setUiLanguage` 并写入 `config.json`。
- **关键坑**：
  1. **反复切换丢原文追踪**：第一次 en→zh 时 `restoreChinese()` 清空了 `trackedText/trackedEls`，再次 zh→en 时 `originalText` WeakMap 仍有旧原文，但 `translateTextNode` 只在“新原文”分支才 `trackedText.add`，导致第二次 zh 切换无法恢复。修复：所有翻译分支都 `trackedText.add(node)` / `trackedEls.add(el)`。
  2. **避免翻译循环**：MutationObserver 会收到自己写 DOM 产生的变更；`translateTextNode` 通过 `originalText` 判断当前值是否已等于 `translate(original, 'en')`，相等则跳过写入；React 主动更新文本时（当前值不等于原文也不等于译文）刷新原文并重新翻译，避免重复翻译或旧译文覆盖新内容。
  3. **整句 vs JSX 拆分节点**：JSX `<span>模组（{n}）</span>` 会渲染成多个文本节点，片段字典包含“模组（”等半句并统一处理全角标点；模板字符串（toast 等）按准静态片段逐段替换，偶尔缺少空格/语序略生硬（例如 “Added and parsedMod”），可后续加整句词条润色。核心 `LauncherError` 长句未收录时会保留中文。
  4. **HTML 实体键**：JSX 文本 `&lt;名称&gt;` 在 AST 提取中是 `&lt;...&gt;`，DOM `nodeValue` 已是 `<...>`；建词条表时需对键做 HTML 实体解码再合并，否则匹配不到。
  5. **原生对话框标题**：渲染层传给主进程 `dialog.pickFile/pickDirectory` 的中文 title/filter 名称不经过 DOM，主进程需要按 `context.config.language` 用同一个 `translateUiText` 本地化。
  6. **E2E 默认英文**：所有中文文案断言（空库提示、Microsoft Client ID 错误等）需改为英文或按语言切换后断言；英文 toast 来自核心错误时需把对应词条加入字典（如“尚未配置 Microsoft 应用 Client ID”）。
  7. 用 MyMemory 批量翻译词条时匿名额度在约 680 条后触发 429（`YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY`），剩余条目需人工补译；自动翻译技术术语（Server side/Module/Resource Package/Configuration）需统一术语归一化（Server/Mod/Resource pack/Profile）。

## 40. electron-builder 打包便携 EXE：electronDist、镜像与文件锁

- **配置**：`packages/desktop/package.json` 增加 `build` 配置（`productName: Lumen Launcher`、`win.target portable x64`、`directories.output: dist-win`、`files: out/**/* + package.json`、图标 `build/icon.ico`、`mac`/`linux` 预留）；`scripts/dist.mjs` 先运行 `build.mjs` 再调用本地 `electron-builder` CLI。
- **避免重复下载 Electron**：`scripts/dist.mjs` 用 `path.dirname(require('electron'))` 得到本机 Electron `dist` 目录并传 `--config.electronDist=<dir>`，否则 electron-builder 会从 GitHub 再下 100+MB Electron；注意安装 electron-builder 后 pnpm 可能产生带 peer 的 Electron 副本（如 `electron@45.8.2_supports-color@...`），若该副本缺 `dist`，`require('electron')` 甚至触发运行时下载，需保证 `packages/desktop/node_modules/electron` 指向的副本已执行 electron postinstall（本地可复制已有 `electron@45.8.2/.../dist` 与 `path.txt`）。`pnpm-workspace.yaml` 的 `allowBuilds` 需包含 `electron-winstaller: true`（pnpm 会写入占位提示）。
- **NSIS 工具下载超时**：portable target 需要 `7zip`/`nsis`/`nsis-resources`；直连 GitHub 报 `connect ETIMEDOUT`。在 dist 脚本中默认设置 `ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`（环境变量已存在时不覆盖）后成功下载并生成便携 EXE。
- **app.asar 被占用**：重复构建时 electron-builder 清理旧输出目录报 `EBUSY: resource busy or locked, unlink '...\resources\app.asar'`（且目录无法删除/重命名，可能由杀毒扫描/索引锁定 `.asar`）。处理：配置 `asar: false`（打包为 `resources/app` 目录）并更换全新输出目录（本仓库用 `dist-win`，在 `.gitignore` 中忽略）；旧的锁定目录只能待进程释放后清理。asar 关闭不影响功能，只是启动略慢。
- **验证**：便携 EXE 首次启动会先解压到临时目录，约 10–15 秒后窗口进程出现并创建 `data/config.json`；验证时要等待足够时间（不要 8 秒就判定失败），测试后结束 `Lumen*` 进程。未配置签名证书：`no code signing certificate configured, signing is skipped`，SmartScreen 提示属正常。
