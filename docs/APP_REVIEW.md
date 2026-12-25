# Application Review Notes — Lumen Launcher

This document summarizes what Lumen Launcher is, why it needs access to Microsoft / Xbox Live / Minecraft Services APIs, and how it handles user data, for reviewers of our application registration (Client ID allowlist request).

## 1. Summary

- **Application name:** Lumen Launcher
- **Applicant / developer:** an individual developer (GitHub: [ChanganLu](https://github.com/ChanganLu)); solo personal project
- **Associated website / source code:** <https://github.com/ChanganLu/Lumen-Launcher>
- **Nature of the project:** personal, non-commercial, educational open-source hobby project written in TypeScript (Node.js + Electron). It is a learning exercise about Minecraft: Java Edition launcher architecture (profiles, content-addressed resource storage, verified downloads, OAuth device-code sign-in, game launching).
- **Intended users:** the developer and a small number of individual players who already own Minecraft: Java Edition and run the launcher locally on their own computers.
- **Commercial activity:** none. No ads, no subscriptions, no telemetry, no analytics, no crash reporting, no user tracking. No Minecraft assets are redistributed by this repository.
- **Affiliation:** not affiliated with, sponsored by, or endorsed by Mojang Studios or Microsoft. "Minecraft" is a trademark of Mojang Synergies AB.

## 2. Why Microsoft / Xbox Live / Minecraft Services APIs are needed

Minecraft: Java Edition requires a Microsoft-account-based session token to launch. Lumen Launcher implements the standard, documented authentication chain to let a user sign in with **their own** Microsoft account and launch a copy of Minecraft that **they own**:

| Step | Endpoint | Purpose |
| --- | --- | --- |
| 1 | `POST https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode` and `/token` | OAuth 2.0 device-code flow (scopes `XboxLive.signin offline_access`, public client, no client secret). The user opens the official Microsoft page in their browser, types a one-time code and signs in there. The launcher polls for the result. |
| 2 | `POST https://user.auth.xboxlive.com/user/authenticate` | Exchange the Microsoft access token for an Xbox Live user token (RPS). |
| 3 | `POST https://xsts.auth.xboxlive.com/xsts/authorize` | Obtain an XSTS token for relying party `rp://api.minecraftservices.com/`. |
| 4 | `POST https://api.minecraftservices.com/authentication/login_with_xbox` | Exchange the Xbox identity token (`XBL3.0 x=<uhs>;<xsts>`) for the Minecraft access token used by the game client. **This is the endpoint that requires the application's Client ID to be allowlisted.** |
| 5 | `GET https://api.minecraftservices.com/entitlements/mcstore` and `GET https://api.minecraftservices.com/minecraft/profile` | Verify that the signed-in account owns Minecraft: Java Edition and read the player's name, UUID, XUID and skin for display in the launcher. |

These are the same public endpoints used by the official Minecraft launcher and by established open-source launchers. We are **not** asking for any other Microsoft Graph permission (no email, contacts, files or profile access beyond what `XboxLive.signin` requires).

The launcher uses its **own** Azure application registration (Application/client ID) created by the developer. We do not reuse, embed or proxy another launcher's Client ID. The refresh token and Minecraft access token obtained from these endpoints are stored only on the user's own computer and are passed only to the local Java game process the user launches.

Other network requests made by the launcher are limited to public content APIs used to download files the user requests for personal use: Mojang version manifest / piston-data / libraries / resources, Fabric Meta & Maven (including the Fabric installer), the official Forge and NeoForge Maven repositories (falling back to the public BMCLAPI mirror when unreachable), a public pack-format index hosted on jsDelivr for resource-pack compatibility checks, Modrinth API, CurseForge API (with the user's own API key), PaperMC Fill API and Purpur API.

## 3. How user credentials and data are handled

- **Passwords / phone numbers / emails:** the launcher never asks for, sees or stores the user's Microsoft password, phone number or email address. Sign-in happens entirely on Microsoft's official web page (`https://www.microsoft.com/link`). No webview or embedded login form is used.
- **Tokens:** the OAuth refresh token and Minecraft access token are stored locally in `<data directory>/accounts.json` (file permissions restricted where possible). They are never transmitted anywhere except to Microsoft's / Xbox's / Minecraft's own endpoints as part of the flow above.
- **Logs:** launch logs, UI logs and `--dry-run` command output redact the access token (`--accessToken ***`). Stage logs for sign-in troubleshooting are written locally to `<data directory>/logs/launcher.log` and contain no tokens.
- **Telemetry:** none. The source code contains no analytics, tracking or error-reporting SDKs.
- **Data sharing:** none. The project has no server backend of its own.

## 4. What the application does and does not do

- It manages local "profiles" (Minecraft version, Vanilla/Fabric/Forge/NeoForge loader, mods, resource packs, JVM options) in human-readable JSON files, and can import local mod/resource-pack files — or files already stored in its local content-addressed library — after a version/loader/mod-side compatibility check (incompatible files require explicit user confirmation to force-import). When importing a server from a game profile, each mod has a Yes/No keep switch with client-only mods defaulted to off; keeping one requires explicit user choice.
- It downloads game files, libraries, assets, mods and server files (Vanilla/Paper/Purpur/Fabric/Forge/NeoForge) from official/authorized public sources, verifies their hashes, and stores them in a local content-addressed library. Mods in the library are annotated with their intended side (client-only / server-only / both / unknown) for display and compatibility hints. Fabric/Forge/NeoForge servers support mods (Modrinth, CurseForge with the user's own key, local files, or objects already in the library) and server instances can be deleted by the user after confirmation.
- Mod version matching accepts exact game versions and versions in the same major family (e.g. a mod declaring 26.4 matches a 26.4.1 profile), and manual override allows pinning any version (mismatches are recorded in the local lockfile with warnings; the game/loader decides whether it actually works).
- Server settings (common `server.properties` options such as online-mode, max players, view/simulation distance, and JVM memory passed via `-Xms/-Xmx`) can be edited per instance in the local UI/CLI and are written to the server's local configuration files when the server is stopped.
- It can launch and stop those local server processes from the desktop UI/CLI (the Java server process runs as a child process of the launcher and is stopped when the launcher exits); each created server is assigned a free local port starting at 25565. It can also import a server from a game profile (filtering client-only mods and resource packs, with optional explicit force-keep) and manage world folders in the library: path references for copying between the user's own profiles and servers (without hashing/copying during scanning), plus explicit world backups stored in the library (with seed/size metadata read from `level.dat`, or a seed manually entered by the user when `level.dat` does not contain one; backing up a running game/server requires the user to acknowledge a risk warning, and backups can be restored or deleted by the user).
- It verifies the integrity of the local instance before each launch and repairs missing or corrupted files from the local library.
- The desktop UI is available in English (default) and Simplified Chinese (user-switchable and persisted locally in `config.json`); it does not perform any network requests for language handling.
- A Windows x64 portable executable can be built locally with `pnpm dist` (`electron-builder`); no code-signing certificate is configured and no auto-updater or telemetry is included.
- It launches the locally installed Java `minecraft` client with the user's own session token.
- It does **not** bypass authentication, does **not** generate or share "cracked" session tokens, does **not** redistribute Minecraft assets, does **not** modify or patch the game jar to circumvent ownership checks, and does **not** act as an authentication proxy or token-sharing service for third parties.
- It does **not** automatically accept the Minecraft EULA on the user's behalf (server instances are created with `eula=false`; accepting requires explicit user action).

## 5. Where reviewers can verify the code

| Topic | File(s) |
| --- | --- |
| Microsoft device-code OAuth (scopes, polling, refresh) | `packages/core/src/auth/microsoft.ts` |
| Xbox Live → XSTS → Minecraft token chain and ownership/profile checks | `packages/core/src/auth/minecraftAuth.ts` |
| Account orchestration, token refresh, launch credential resolution | `packages/core/src/auth/authService.ts`, `packages/core/src/auth/accountStore.ts` |
| Redaction of access tokens in logs/commands | `packages/core/src/launch/arguments.ts` (`redactCommand`), `packages/core/src/launch/launcher.ts` |
| Automated tests of the auth chain against local mock servers (no real credentials) | `packages/core/test/auth.test.ts`, `packages/core/test/integration.test.ts` |
| Human-readable explanation of the sign-in flow and error handling | `docs/MSA_LOGIN.md` |
| Build / test / directory conventions | `docs/AGENTS.md` |
| Desktop UI (settings → account: device-code dialog, account list) | `packages/desktop/src/renderer/pages/SettingsPage.tsx` |

Test coverage note: the full flow (device-code polling, pending/slow_down/expired/declined handling, XBL/XSTS request formats, `login_with_xbox` identity-token format, entitlement and profile retrieval, token storage/refresh, and launch argument generation with log redaction) is covered by automated tests using local mock endpoints. The real Microsoft/Xbox Live/XSTS steps have also been exercised against live endpoints during development; the only remaining blocker for real Minecraft sign-in is the Client ID allowlist approval for `login_with_xbox`.

## 6. Current status

- The project is functional for offline accounts and for all local launcher features (profiles, mod downloads from public APIs, verified downloads, Java runtime handling, launching with an offline account, server jar creation).
- Real Microsoft-account sign-in completes the Microsoft OAuth, Xbox Live and XSTS steps, and stops at `login_with_xbox` with HTTP 403 `Invalid app registration` until this application's Client ID is approved and added to the allowlist.
- We are submitting this application's Client ID and Directory (tenant) ID through the official AppID approval form and respectfully request review.
