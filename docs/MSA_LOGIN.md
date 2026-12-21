# 微软正版账号登录（Microsoft 设备码流程）

Lumen Launcher 使用微软官方的 **OAuth 2.0 设备码流程（Device Code Flow）** 登录 Minecraft Java 版正版账号，全程**不需要也不应该**把 Microsoft 账号、密码、手机号或邮箱告诉启动器：

1. 启动器向 Microsoft 申请一个一次性“设备码”（形如 `ABCD-EFGH`），并打开浏览器到 `https://www.microsoft.com/link`。
2. 你在**微软官方页面**输入设备码，登录自己的 Microsoft 账户并同意授权（与登录 Outlook / Xbox 网页完全一样，可正常使用两步验证）。
3. 启动器在后台轮询直到授权完成，然后依次换取：
   `Microsoft access token → Xbox Live（XBL）→ XSTS（RP: rp://api.minecraftservices.com/）→ Minecraft access token`，并调用 Minecraft 服务获取你的玩家名、UUID、XUID 与皮肤。
4. 登录成功后账号保存在数据目录的 `accounts.json` 中；启动游戏时使用正版令牌（`--accessToken`、`--uuid`、`--xuid`、`--username`），并把访问令牌自动续期。

> 关于您提供的“微软账户手机号”：它只是 Microsoft 账户的一种登录别名，**本启动器完全不需要它，也不会保存它**。请不要把密码、验证码或手机号发给任何第三方工具或他人；登录只在微软官方页面进行。

## 为什么需要你自己的 Client ID

第三方启动器不能复用其他启动器的 Azure 应用 ID（各启动器项目明确要求使用各自注册的 Client ID，且微软会按应用做审核/限流）。因此需要你在 Azure 免费注册一个属于你自己的“公共客户端”应用，把 **Application (client) ID** 填进启动器一次即可（CLI 可用环境变量 `LUMEN_MS_CLIENT_ID`）。

### 注册步骤（约 2 分钟，免费，无需 Azure 订阅）

1. 用任意 Microsoft 账户登录 [Azure 门户 → 应用注册](https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade)（首次使用需同意基础目录，自动创建免费默认目录）。
2. 点击 **新注册**：
   - 名称：任意，例如 `Lumen Launcher`；
   - **受支持的账户类型**：选择「仅个人 Microsoft 账户」（或包含个人账户的选项）；
   - 重定向 URI：**留空**（设备码流程不需要）；
   - 点击「注册」。
3. 在应用左侧进入 **身份验证（Authentication）** → 拉到「高级设置」→ **允许公共客户端流（Allow public client flows）** 设为 **是** → 保存。
4. 回到应用 **概述（Overview）**，复制 **应用程序(客户端) ID**（形如 `12345678-1234-1234-1234-1234567890ab`）。

### 在启动器中使用

- **桌面端**：设置 → 账号 → 切到「Microsoft 正版账号」→ 把 Client ID 粘贴到「Microsoft 应用 Client ID」并保存 → 点击「使用 Microsoft 登录」→ 在弹出的设备码窗口中打开微软页面并输入设备码 → 授权完成后自动关闭并显示玩家名、UUID、XUID。登录成功后会自动切换为使用正版账号启动。
- **命令行**：

```bash
# 保存 Client ID（也可用环境变量 LUMEN_MS_CLIENT_ID）
lumen config set ms-client-id <你的 Client ID>

# 登录（会打印验证网址与设备码；浏览器完成授权后自动保存并切换为正版账号）
lumen account login

# 可选：校验登录得到的账号必须是你期望的玩家名 / UUID（任一不匹配则报错退出）
lumen account login --expected-name <期望的玩家名> --expected-uuid <期望的 UUID>

lumen account status          # 查看账号模式、Client ID 是否已配置、已登录账号与令牌到期时间
lumen account use <玩家名>    # 在多个已登录账号间切换活跃账号（或 account use offline 切回离线）
lumen account refresh         # 立即用 refresh token 刷新当前活跃账号的凭据
lumen account remove <玩家名> # 移除本地保存的该账号凭据
```

桌面端也可以验证指定账号：登录完成后在账号卡片上确认显示的玩家名 / UUID 是否与你期望的账号一致；CLI 可用上面的 `--expected-name/--expected-uuid` 做硬校验（例如填写你希望登录的玩家名与 UUID，不匹配时命令会报错退出并显示实际登录的账号）。

## 重要：HTTP 403 `Invalid app registration`（Client ID 白名单）

如果你已经完成 Azure 应用注册与“允许公共客户端流”配置，设备码登录后微软页面也提示“已登录”，但启动器最后仍报错：

```
换取 Minecraft 访问令牌失败（HTTP 403：Invalid app registration, see https://aka.ms/AppRegInfo for more information）
```

这**不是** Azure 应用配置错误，也不是账户没有购买游戏。原因是：Mojang 对可以调用 `https://api.minecraftservices.com/authentication/login_with_xbox` 的 Microsoft Entra 应用（Client ID）实行**白名单（allowlist）**。新注册的 Azure 应用默认不在名单内，无论 Entra 里的账户类型、公共客户端流、重定向 URI、API 权限如何设置，最后一步都会被 Minecraft 服务以 403 拒绝。HMCL、Prism 等启动器能直接登录，是因为它们使用的是早已获批、长期在名单内的自己的 Client ID。

**处理办法**（任选其一，推荐第 1 条）：

1. **向 Mojang 申请把该 Client ID 加入白名单**：打开官方页面 <https://aka.ms/AppRegInfo>（即 <https://help.minecraft.net/hc/en-us/articles/16254801392141>），按页面说明填写应用审批表单（该页面内的申请表单入口是 Microsoft Forms；Microsoft Q&A 2026-08 的案例中，开发者提交后收到 Mojang Enforcement 的邮件，确认应用符合条件并被加入白名单；也有案例被指引联系 Xbox Developer / ID@Xbox，且审批不保证通过、需要等待）。提交时如实说明这是个人/实验性启动器、附上你的 Application (client) ID 与用途即可。获批后回到启动器用**同一个 Client ID**重新登录，无需改动任何配置。
2. 在等待审批期间继续使用**离线账号**（设置 → 账号 → 离线账号），或先用其它已获批准的启动器登录游戏。

> 不要复用 HMCL、Prism 等其它启动器的 Client ID：各项目明确要求使用各自注册的 ID，复用他人 Client ID 不符合规则，也可能随时被撤销或导致账号风险。
>
> 启动器已把该错误单独识别为 `MC_APP_NOT_ALLOWLISTED`，并在数据目录 `logs/launcher.log` 中记录各阶段结果（设备码 → Xbox Live → XSTS → login_with_xbox，不含令牌），便于确认失败位置。

## 令牌与隐私

- 启动器只向微软申请 `XboxLive.signin offline_access` 范围；不读取邮件、联系人等任何其它数据。
- `accounts.json` 保存：玩家名、UUID、XUID、皮肤地址、登录时间、到期时间，以及 `plain:` 前缀的本机凭据（`refresh_token` 与 Minecraft 访问令牌）。文件权限尽量设为 0600（Windows 上为尽力而为）；**请勿把数据目录或 accounts.json 分享给他人**。
- 启动日志与 `--dry-run` 打印的命令行会把 `--accessToken` 的值脱敏为 `***`；令牌不会写入 `profiles/*.json`、`library/` 或日志文件。
- 退出/换机时可在桌面端「移除」账号或直接删除 `accounts.json` 对应条目；这不会影响 Microsoft 账户本身。

## 常见错误与处理

| 错误 | 原因与解决办法 |
| --- | --- |
| 尚未配置 Microsoft 应用 Client ID | 按上文注册 Azure 应用并粘贴 Client ID，或设置环境变量 `LUMEN_MS_CLIENT_ID`。 |
| Microsoft 应用 Client ID 无效或未启用公共客户端 | Client ID 抄错，或 Azure 应用的「允许公共客户端流」未设为「是」。 |
| 设备码已过期或无效 | 设备码约 15 分钟有效且只能用一次，重新点击「使用 Microsoft 登录」获取新码。 |
| 已取消 Microsoft 登录授权 | 你在微软页面点击了拒绝/取消，重新发起并在页面同意即可。 |
| 该 Microsoft 账户尚未创建 Xbox 档案（XErr 2148916233） | 先用该账户登录一次 <https://www.xbox.com> 或 Xbox 应用完成档案创建，然后重试。 |
| 这是未成年账户，需要加入 Microsoft 家庭组（XErr 2148916238） | 让家长/监护人通过 <https://account.microsoft.com/family> 把该账户加入家庭组。 |
| 该账户所在地区不支持 Xbox Live（XErr 2148916235） | 检查 Microsoft 账户资料中的国家/地区设置。 |
| 该 Microsoft 账户未拥有 Minecraft Java 版，或尚未创建游戏档案 | 确认登录的是已购买 Java 版的账户，并在 <https://www.minecraft.net> 创建过档案。 |
| Minecraft 服务拒绝了当前 Microsoft 应用 Client ID（HTTP 403：Invalid app registration） | 你的微软登录与 Xbox/XSTS 授权均已成功，但该 Client ID 不在 Mojang 的 Minecraft Services 白名单中（新 Azure 应用默认如此，与 Entra 配置无关）。请按上文“HTTP 403 Invalid app registration”一节的流程通过 <https://aka.ms/AppRegInfo> 提交审批，获批后用同一 Client ID 重试；期间可继续使用离线账号。 |
| Microsoft 登录凭据已过期或已被撤销 | 刷新令牌失效（例如改了密码/撤销授权），在账号页面重新登录即可。 |
| 启动时提示尚未登录 Microsoft 账号 | 账号模式是「Microsoft 正版账号」但还没有活跃账号：先登录，或切回「离线账号」。 |

> 提示：部分网络环境下 `login.microsoftonline.com`、`*.xboxlive.com` 或 `api.minecraftservices.com` 可能无法直连，请确保网络可以访问这些微软/Mojang 服务。
