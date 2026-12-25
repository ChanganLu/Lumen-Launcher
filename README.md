# Lumen Launcher

**Lumen Launcher** is a **personal, non-commercial, educational** Minecraft: Java Edition launcher written in TypeScript (cross-platform Node.js core + command-line interface + Electron desktop UI).

> **Personal learning project.** This is a solo hobby project created for learning and experimentation (TypeScript/Node.js, Electron, Minecraft's Java Edition launch process, OAuth device-code sign-in, content-addressed storage, download integrity verification). It is **not** a commercial product, is **not affiliated with or endorsed by Mojang Studios or Microsoft**, and is **not distributed for profit**. There is no telemetry, no advertising, and no data collection. The source code is public for transparency and for application-registration review.

- Author: an individual developer (GitHub: [ChanganLu](https://github.com/ChanganLu))
- Repository: <https://github.com/ChanganLu/Lumen-Launcher>
- Reviewer notes (API usage, data handling, where to find the relevant code): [docs/APP_REVIEW.md](docs/APP_REVIEW.md)

## Why this app uses Microsoft / Xbox Live / Minecraft APIs

To let a player launch Minecraft: Java Edition that they already own, Lumen Launcher implements the same standard sign-in flow used by the official launcher and other open-source launchers:

1. **Microsoft identity platform (OAuth 2.0 device-code flow)** — `login.microsoftonline.com/consumers/oauth2/v2.0/devicecode` and `/token` with scopes `XboxLive.signin offline_access`. The user opens Microsoft's official page in a browser, enters a one-time device code and signs in there. **The launcher never sees or handles the user's Microsoft password, phone number or email.**
2. **Xbox Live / XSTS** — `user.auth.xboxlive.com/user/authenticate` and `xsts.auth.xboxlive.com/xsts/authorize` (relying party `rp://api.minecraftservices.com/`) to obtain an Xbox identity token for the signed-in account.
3. **Minecraft Services** — `api.minecraftservices.com/authentication/login_with_xbox` to obtain the Minecraft session token required to launch the game, then `entitlements/mcstore` and `minecraft/profile` to verify game ownership and read the player's name, UUID and skin. These tokens are passed to the locally installed Java game process only.

The launcher uses its **own self-registered Azure public client application** (Application/client ID). For personal accounts, `login_with_xbox` requires the app registration to be on Mojang's allowlist; this project's own client ID has been submitted for review. No other launcher's client ID is reused.

Other network access is limited to public, official content APIs used to download files the user explicitly requests for their own use: Mojang version metadata and asset/library servers, Fabric Meta/Maven (including the Fabric installer), Forge/NeoForge Maven repositories (with BMCLAPI mirror fallback, including a repackaged NeoForge installer pointing at the mirror when the official Maven is unreachable), the Modrinth API, the CurseForge API (only with the user's own API key), the PaperMC Fill API and the Purpur API. **No Minecraft assets or game files are included in this repository.**

## Features

- **Profiles with readable lockfiles** (`profiles/<id>.json`): Minecraft version, loader (Vanilla / Fabric / Forge / NeoForge), mods and resource packs, JVM options, manual overrides.
- **Content-addressed resource library** (`library/objects/<xx>/<hash>`): game client, libraries, assets, mods, resource packs and server jars are stored once by hash; usage counts are display-only and never trigger automatic deletion.
- **Verified downloads**: SHA1/SHA256/SHA512/MD5 verification depending on the source, retries, and automatic fallback between Mojang's official servers and the BMCLAPI mirror.
- **Mods & resource packs**: Modrinth (search, versions, required dependencies, release/beta/alpha channels) and CurseForge (requires the user's own `x-api-key`). Naming a project auto-selects the newest matching release version; matching accepts exact game versions and versions in the same major family (e.g. a mod declaring `26.4` matches a `26.4.1` profile, with exact matches preferred), while still requiring a matching loader for mods. Manual override lets the user pin **any** version (including game-version or loader mismatches, and older resource-pack versions); such forced selections are recorded in the lockfile with reasons, warned about at launch/dry-run/server start, and otherwise left for the game/loader to accept or reject.
- **Local mod / resource pack import with compatibility check**: importing a local `.jar`/`.zip` inspects `fabric.mod.json`, `quilt.mod.json` (recognised, unsupported), `META-INF/mods.toml` / `META-INF/neoforge.mods.toml`, legacy `mcmod.info` (Minecraft and loader version ranges) or `pack.mcmeta` (pack formats, using a bundled version-to-format table). Incompatible files are rejected by default and can be **force-imported** after explicit confirmation; the launcher logs a warning at launch and lets the game/loader report real incompatibilities. The file itself is stored in the content-addressed library.
- **Mod side annotation & importing from the library**: mods in the content-addressed library are tagged with their intended side — client-only, server-only, both, or unknown — derived from Fabric `environment`, legacy `mcmod.info` flags and Modrinth’s `client_side`/`server_side` (Forge/NeoForge `mods.toml` has no standard mod-level side flag, so local Forge/NeoForge files stay "unknown"). Side mismatches are reported as incompatibilities during local/library imports (and can be force-imported). Profiles and Fabric/Forge/NeoForge servers can import already-stored mods or resource packs directly **from the library** (without searching online or picking a local path again); a local file can also be saved to the library first from the Library page or with `lumen library import`.
- **Microsoft account sign-in**: device-code flow, Xbox Live → XSTS → Minecraft token chain, automatic token refresh, multiple accounts. Offline accounts remain available for local testing. Access tokens are redacted from logs.
- **Game launch**: builds classpath/JVM/game arguments from the version JSON, plans natives directories, selects or downloads a suitable Java runtime, validates the instance before launch and repairs missing/corrupt files from the resource library.
- **Servers**: creates Paper (Fill v3 API), Purpur, Fabric, Forge, NeoForge or Vanilla server instances in a directory separate from client instances, verifies downloaded files / installer output, and generates `server.properties` plus an `eula=false` template. Accepting the Minecraft EULA always requires explicit user confirmation. Server instances can be deleted after confirmation (the shared library is never deleted), and Fabric/Forge/NeoForge servers support adding/removing mods (Modrinth, CurseForge with the user's key, local files, or library objects with the same compatibility check and force-import flow).
- **Server process control & ports**: start/stop servers directly from the desktop app (managed background process with live console output and graceful `stop` via stdin, falling back to force-kill on timeout) or foreground via CLI `lumen server start`. On creation each server automatically gets a free port starting at 25565 (skipping ports configured on other instances and ports already bound on the system); startup re-checks the port and reports a readable error if it is occupied.
- **Server configuration**: per-server settings dialog / CLI `server config` edits common `server.properties` options (online-mode, max-players, view/simulation distance, MOTD, port, difficulty, gamemode, PvP, whitelist, allow-flight, command blocks, spawn protection) and Java `-Xms`/`-Xmx` memory stored in `server.json`; saving updates the files atomically (validation is all-or-nothing), changes are refused while the server is running, and the launch command preview/actual start use the saved memory values.
- **Import a server from a game profile**: keep the profile's Minecraft version and loader/loader version, automatically filter out client-only mods and resource packs (servers do not load client resource packs). The import dialog resolves each mod's side from the backend (profile metadata, content-addressed library metadata/file contents, or Modrinth project data) and gives every mod a **Yes/No keep switch** (default off for client-only mods, on otherwise); keeping a client-only mod force-imports it (the server/loader will report an error at startup if incompatible), and any mod can be excluded manually. Failed mods are reported without aborting the import.
- **Worlds in the library (path references, backups and seeds)**: "Worlds" is a type option in the Library type dropdown. The library can scan and record worlds from profiles (`saves/<world>`) and servers (`level-name`) **without copying or hashing large world folders**, reading the world seed from `level.dat` (Data.Seed or Data.WorldGenSettings.seed). If a world's `level.dat` contains no seed (or cannot be parsed), the seed can be entered manually (64-bit signed integer; shown with a manual badge, preserved across rescans and used when backing up — CLI `world set-seed` / `world backup --seed` / UI seed dialog and backup dialog input); when importing into another profile or a server, the target copies the world folder. Worlds can also be **backed up into the library** (`library/world-backups/<id>/world` with an index recording seed, size, file count, creation time and source); if the source game/server is currently running, the backup is refused by default and the UI/CLI requires an explicit risk confirmation (`强制备份` / `--force-running`) and marks the backup as forced-while-running. Backups can be restored to any profile or server. Existing targets are protected unless overwrite is explicitly enabled, and running targets are refused to avoid copying live saves.
- **Experimental shared storage** (off by default): hard links / symbolic links into the resource library, gated behind a two-step confirmation with explicit risk text; turning it off restores real file copies.
- **Directories & themes**: configurable data directory, library directory and per-profile instance directory; dark/light/system themes with five accent colors.
- **UI language**: the desktop interface is in **English by default** and can be switched to Simplified Chinese in Settings → Language (immediately applied and persisted in `config.json` for the next launch; CLI `lumen config set language en|zh`). Game profiles are labeled **Game Profiles** / 游戏配置.
- **Windows executable**: `pnpm dist` builds a self-contained Windows x64 portable executable (`packages/desktop/dist-win/Lumen-Launcher-1.0.0-portable.exe`, unsigned; `pnpm dist:dir` outputs the unpacked folder). macOS/Linux packaging targets are configured but not yet built or verified.

## Repository layout

```
packages/core        @lumen/core — platform-independent launcher core (no Electron dependency)
  src/auth           Microsoft device-code OAuth, Xbox Live/XSTS/Minecraft token chain, account store
  src/library        content-addressed resource library, materialization strategies, installer
  src/mojang         version manifest/JSON, rules, asset index, Java runtime
  src/loaders        Fabric, Forge, NeoForge services and LoaderInstallerService (installer client/server flows)
  src/importer       local mod/resource pack inspection and bundled pack-format table
  src/modrinth, src/curseforge, src/server (Paper/Purpur/Fabric/Forge/NeoForge/Vanilla, ports, process runner, mods, delete), src/library (CAS, worlds.json path references), src/launch, src/profile
  test               165 unit/integration tests (vitest, offline with local mock servers)
packages/cli         @lumen/cli — command-line interface (Profile / library / Java / account / server)
packages/desktop     @lumen/desktop — Electron + React desktop UI (Profiles / Servers / Library / Settings)
docs/                reviewer notes, architecture/build notes, pitfalls, changelog, handoff notes
scripts/             minimal example script
```

## Getting started (development)

Requirements: Node.js ≥ 20, pnpm 12. (Windows is the primary tested platform; the core is written to be cross-platform.)

```bash
pnpm install          # installs dependencies (see .npmrc for the Electron binary mirror)
pnpm typecheck        # TypeScript type check
pnpm test             # 165 unit/integration tests, no external network needed
pnpm build            # builds CLI and desktop app
pnpm start            # launches the Electron desktop app (English UI by default)
pnpm dist             # builds the Windows x64 portable .exe (output: packages/desktop/dist-win/)
pnpm example:minimal  # create a 26.4.1 + Fabric profile, download, and launch to the main menu
```

For a personal Microsoft account, a device-code sign-in requires your own Azure app registration's Application (client) ID (set in Settings → Account, or via `lumen config set ms-client-id <ID>`) and Mojang's allowlist approval for that client ID for Minecraft Services sign-in. See [docs/MSA_LOGIN.md](docs/MSA_LOGIN.md) (Chinese) for detailed steps and error explanations.

## Privacy and data handling

- All account data and tokens are stored **locally** in the user's data directory (`accounts.json`, file permissions restricted where possible). Nothing is uploaded anywhere.
- Access tokens are redacted (`***`) from launch logs, UI logs and `--dry-run` command output.
- No telemetry, analytics, crash reporting or advertising SDKs are included.
- Microsoft passwords, phone numbers and email addresses are never requested, transmitted to, or stored by the launcher; sign-in happens entirely on Microsoft's official web page.

## Status and limitations

Work in progress, built for personal learning. Vanilla, Fabric, Forge and NeoForge client loaders are implemented (Forge/NeoForge installer, resolve, install and dry-run launch verified; a real GUI launch with these two loaders is still to be confirmed). Servers can be started/stopped while the launcher is running (desktop managed background process or CLI foreground). **Real-machine verification is currently claimed only on Windows 10 x64**; a Linux amd64 desktop test in a VMware VM failed to open a window, and macOS/Linux desktop builds are not verified. The Windows portable exe is unsigned (SmartScreen may warn), and idiomatic English for a few long backend diagnostic messages is still being refined. Independent daemon/RCON, Paper/Purpur plugin management, Quilt, server-side shared hard links, auto-update/installers and full Microsoft account features beyond sign-in are not implemented. Some developer documentation under `docs/` is written in Chinese; the English summary for reviewers is [docs/APP_REVIEW.md](docs/APP_REVIEW.md).

## Documentation

- [docs/APP_REVIEW.md](docs/APP_REVIEW.md) — English overview for application-registration reviewers
- [docs/MSA_LOGIN.md](docs/MSA_LOGIN.md) — Microsoft sign-in setup and troubleshooting (Chinese)
- [docs/AGENTS.md](docs/AGENTS.md) — build commands, directory conventions, testing
- [CHANGELOG.md](CHANGELOG.md) — feature history and known limitations
- [docs/PITFALLS.md](docs/PITFALLS.md) — engineering pitfalls encountered
