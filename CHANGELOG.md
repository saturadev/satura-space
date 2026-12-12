# Changelog

## 3.6.0 — 2026-12-12

- **Complex Task** — a built-in plugin for big jobs where every step is checked and you watch the checks. The agent you talk to plans the work and runs it alone or with research, builder, tools and critic subagents in build and review rounds, and keeps the plan current. A live flowchart in its tab shows every step with progress, milestones and media, questions to you come as cards in the same tab, and the Complex Task Manager lists every task with its findings, the orchestrator log and an archive. Every 3D preview card turns with a drag. On the phone the manager, task details, step sheet, cards and archive are made for touch, and an agent's tab with its Complex Task, plan and reports shows as one group you switch between.
- **Floating Space** — a panel over any project with its own agent tabs. Save agent presets as shortcuts with a key chord, set cron schedules that start an agent on time, and see the history of every run. The home page has a Scratchpad text field, and a new agent starts even when no project folder is ready.
- **Poses for staging prefabs** — a staging script can declare key poses. Pick one in the new Poses row of the Staging panel, drag its handles in the Tuner's scene view, set the timings, undo and save. Poses are kept on the staging component, `ApplyPose` and `BlendPose` use them in scenarios, and handles can also bind to the game's own numbers: points, directions, angles, distances, numbers and toggles.
- **Hot reload** — new fields in classes patch live and sit beside each object until the next restart, files that only compile together patch together once the last one is saved, and a change that needs a restart is named. A patch compiles only the saved files, so it is faster, plugin DLLs keep the fast path, and a class's static constructor no longer runs again. `unity.restart()` restarts once for every agent on the project and starts their loops again, and Play right after a compile skips Unity's domain reload.
- **Tuner in Play Mode** — the game keeps its frame cap while a Tuner is open, and the Tuner redraws at 30 fps, 60 while you drag or move the camera, so it costs the editor less.
- **`satura` CLI** — `satura status`, `open`, `exec`, `dialogs`, `answer` and `quit` drive the running app from a terminal. `SATURA_SINGLE_WINDOW=1` opens projects in the main window.
- **Agents** — an agent resumes and relaunches on the model and effort it was started with. Folders are marked trusted for Claude Code, Codex and Cursor before an agent starts there. Terminal links open on a plain click, in a Satura Space browser tab or your default browser, and every path the app shows opens by its type.
- **Pair a phone once per computer** — one pairing now covers every Satura Space on the computer: the installed app, a dev build and every dev instance. When the phone connects to one of them, it learns the others and connects to each without pairing again; removing a phone in one app removes it in all of them. The first app to start on this version keeps its paired phones; phones paired only with another app pair once more.
- **Your own relay** — Settings › Mobile has a Relay field, saved for every Satura Space on the computer; empty means the hosted relay. Your relay serves its own copy of the phone app, and pairing links open it there instead of remote.saturaspace.com, with no account. The relay folder has scripts/local.sh and local.ps1 to build and start it in one command, a Docker Compose file that builds the phone app into the image with Caddy for TLS, and the Satura Remote README has a "Run your own relay" section.
- **The phone opens faster** — it opens its socket to the last relay at once and gets the desktop's state with the welcome, so the project list is live in about 1.7 s instead of 2.5 s on a warm start and 2.1 s instead of 4 s cold. From the first frame it shows its real layout as a skeleton with a progress line, and what it remembers from your last visit is marked as not live yet.
- **Tuner and terminal on the phone** — the Staging panel is a full-width list that opens each report full screen, the pose board works on the phone with poses dragged by finger in the scene view, every Tuner section folds or fills the panel, kept per project, and the Inspector and Hierarchy are rebuilt for touch: every field type edits by finger, Unity's component menu and Add Component open from the phone, and long-press on a hierarchy row gives the desktop's actions. Colour, object, curve and gradient pickers and Add Component open as full-screen sheets with no keyboard until you tap search, materials edit by touch like Unity's own material inspector, a component with its own Unity editor opens alone in Unity's layout, a rename keeps your place, the landscape hierarchy is wider and resizable, pose labels in the scene view never cover a handle, and every Tuner section uses the phone header's compact scale, so the scene view gets more room. Typing `/` in the terminal's input field shows Claude Code's own command suggestions, and the phone no longer shows toasts or banners: a tap that failed marks its own control.
- **Star on GitHub** — the app asks once whether you'd like to star the repository. Later asks again in three days; with the GitHub CLI signed in, the star is set from the app, otherwise GitHub opens. After that, or when your account already starred it, it never asks again.
- **Fonts** — a `Fonts` helper and an agent guide page for TMP SDF and pixel text.
- **Fixes** — after a staging run or a camera video ended, the game kept a fixed step per frame, so its speed followed the frame rate. A big tool result in an agent transcript no longer freezes the app. Reports show one loading state and open media in their own full-screen viewer, and videos play with sound. A busy editor is waited out instead of restarted when a command times out, and `satura_exec` no longer blocks the app while a snippet compiles. Adding a player is refused with the reason while the build target isn't the editor's standalone platform. Usage limits come from one Claude source. On Windows, closing a terminal tab ends its whole process tree. Unity's `Packages/packages-lock.json` no longer shows up as changed in git because of the engine's entry. Dependency updates: ws, cross-spawn, dompurify, minimatch and tar.

## 3.5.3 — 2026-11-29

- **Hot reload no longer crashes the editor** — saving a file that adds a field to a class with live objects made the patched code read memory those objects don't have, and Unity died with SIGSEGV in the middle of Play. Such a save is now refused whole: nothing is patched, the game keeps the old code, and the console names the fields. Stop and refresh to load it.
- **Hot reload patches methods that return or take structs** — a method whose signature uses a struct from the same assembly failed with `Invalid IL code … ret` and silently stayed on the old code, while other methods in the same file were patched. These methods patch now. A save is applied whole or not at all, a save that failed is tried again in full on the next one, and every save hot reload did not apply shows in the Notes of the `satura_exec` reply, not only in the Unity console.
- **Unity Player after a crash** — when the editor crashed in Play and an agent relaunched it, the Player panel stayed black at 0 fps while Unity rendered and streamed. The new editor now takes over the panels of the one that exited.
- **Unity Player** — the black area the panel shows when there is no picture (starting, Edit Mode, stopped) has the aspect ratio of the stream resolution you picked, not always 16:9.
- **Fixes** — `unity.stop()` on a dead editor fails with the reason instead of reporting success. When Unity is stopped from the Player menu, a `unity.exec` already running ends with "Unity is stopped" right away instead of waiting for the editor to quit. `unity.capFps()` fails on a dead, stopped or frozen editor instead of returning as if the cap applied, and returns at once when the cap is already set. `unity.relaunch()` says when a crash left `Assets/_Recovery` or `mono_crash` files in the project. Editors that Satura Space starts no longer warn about Release code optimization when hot reload starts: they already run with inlining off.

## 3.5.2 — 2026-11-27

- **Agents keep working across an app update** — an agent whose terminal stayed open while Satura Space updated could no longer run `satura_exec`: every call, even `return 1`, failed with `Error -3 while decompressing data: incorrect header check`. The MCP server read its own code from the app's files on demand, and the update had replaced them. It now loads everything into memory when it starts, and if the app it came with is replaced, the agent gets a plain message to restart instead of a cryptic error. Agents started on 3.5.1 or older still need one restart after this update.

## 3.5.1 — 2026-11-27

- **Unity 6.6** — projects on Unity 6000.6 open again. The `playables` plugin called `GetInstanceID`, which Unity 6.6 refuses to compile, so the editor started in Safe Mode and never connected. The engine and its plugins also stopped using `FindObjectsSortMode` and `Light.GetLights`, which Unity 6.6 marks obsolete, so they keep compiling when Unity removes those too.

## 3.5.0 — 2026-11-26

- **Monetization and Publishing references** — two built-in plugins with no code, each a page in the agent guide plus HTML pages for you: how web games earn, the ad rules every portal shares, how to set up a Unity web build, and how each platform takes builds (CLI, API, MCP or web console). Nothing that changes is copied into them: limits, revenue shares, SDK versions and commands link to the platform's own pages, and the agent reads those live before it acts. Ask your agent to show you a page.
- **Trends** — a built-in reference for finding what is rising on TikTok and Instagram. Your agent sets up its own Playwright browser in `~/.satura-trends`, separate from your Chrome. You sign in to your own account there, and it reads your feed, searches, hashtags and TikTok's public trend lists at a person's pace without liking, following or commenting. You get five to ten formats with numbers, example links and a game idea for each, and the files stay in the project's `.sspace/trends/`.
- **Plugins** — a plugin's `pages/` folder lands next to its page in the agent guide, so a plugin can be a reference with no code at all.

## 3.4.0 — 2026-11-26

- **Playable ads from a Unity game** — the built-in `playables` plugin turns a Unity scene into a playable ad: one HTML file with the real game logic and no Unity runtime inside. The editor exports the scene, prefabs, animations, sprites, meshes, materials and audio; a small JS runtime re-implements the part of the UnityEngine API games use (2D, uGUI, Animator, coroutines, and on demand a WebGL 3D renderer, 3D physics and Web Audio); the agent writes each gameplay script once more in JS with the same names, and the plugin packs it. `playables.init`, `scan`, `export`, `pack`, `size`, `verify`, `preview` and `networks` in `satura_exec`, each also an app handle, and a page in the agent guide that walks an agent through any game.
- **Checked against Unity** — `playables.verify` plays the same seeded input in the HTML and in the project's editor in play mode on a fixed 60 fps step and compares the game state after every step. A match-3 from GitHub matches Unity in 340 of 340 states, a 3D helix jump with rigidbody physics in 162 of 162.
- **Fits the ad budget** — sprite atlases and textures go to WebP at a chosen scale and quality, meshes are reduced with quadric edge collapse and quantized, audio is trimmed and re-encoded to Opus, and `playables.size` shows where every byte goes.
- **Every big ad network** — `playables.networks` writes a ready variant for AppLovin, Unity Ads, ironSource, Mintegral, Google Ads, Meta and TikTok, each with that network's CTA call, lifecycle, container and size limit, and checks each one in a hidden page under a mock of the network API.
- **Plugins** — main-process plugins can open hidden offscreen pages, zip files, and read their own files live from the repo in dev builds.

## 3.3.0 — 2026-11-22

- **A game from a video** — The start screen has a Copy tab: paste a link, pick Claude Code's model and effort, and that's all. Paste a link to a short video (TikTok, Instagram Reels, YouTube Shorts, X, or any page yt-dlp reads) and Satura Space downloads it, cuts it into frames, creates a project on the newest Unity you have installed and starts your agent on a small game that plays like the clip, with its own names, characters and art. The agent first looks on GitHub for the best open-source solutions to the clip's core mechanic, adapts only permissively licensed ones and credits them. The agent films the gameplay and renders a Remotion video with the clip next to the game, saved as `ClipToGame/clip-vs-game.mp4`. A bad, private or removed link shows the reason in the window and no project is created.
- **Clip to game plugin** — the built-in `clipgame` plugin does the download, the frames and the render, and adds `clipgame.fetch(url)`, `clipgame.render()` and `clipgame.info()` to `satura_exec` plus a page in the agent guide. In a project you already have, give your agent a link and `clipgame.fetch` brings the clip in, and the game goes into its own `Assets/ClipGame/<name>/` folder. The first use downloads yt-dlp and installs the Remotion tools once per computer; rendering needs Node.js 18 or newer.

## 3.2.2 — 2026-11-22

- **Hot reload works with the live game** — a patched method now reads and writes the running game's static fields and uses its types, so `GetComponent<T>()`, `typeof`, `is` and `as` find live objects instead of missing them. Before, patched code worked on a separate copy of every class, and statics restarted from their defaults. Fields, methods and types added in the edit still run on that copy until you stop and refresh, and the console names each of them once.

## 3.2.1 — 2026-11-12

- **Plugins on the phone** — Satura Remote opens plugin panels, built-in and the project's own, from New session → Plugins. A project plugin reloads on the phone when its files change.
- **Free Assets on the phone** — a phone layout with search, filter chips, a two-column grid and a full-screen details view. Importing shows each step with a progress bar, and a failed import shows the error with Try again.
- **Fixes** — a Free Assets download that stops sending data fails after 30 seconds instead of hanging.

## 3.2.0 — 2026-11-12

- **Project plugins** — an agent writes a plugin straight into the project's `.sspace/plugins/<name>/`, and the app picks it up while it runs: a panel with the dashboard kit, functions the agent calls as `plugins['<name>'].fn()` from `satura_exec`, and notes for agents. Saving a file reloads it. Panels and functions run in the same sandboxes as dashboard widgets and agent scripts, never as Node in the app, and `.sspace/` stays out of git.
- **Plugins menu** — New session → Plugins lists Built-in plugins (Free Assets) and This project's plugins, and New plugin… starts your agent on a plugin you describe.
- **Agents** — `plugins.list()`, `plugins.open(name)` and `plugins.read(name)` show a plugin's panel and its compile errors, so an agent can write and fix a plugin on its own. The agent guide has a new plugins page.

## 3.1.1 — 2026-11-12

- **Dropdowns open in place** — a dropdown inside a panel, like the source filter in Free Assets, opens right under its button instead of somewhere else in the window.

## 3.1.0 — 2026-11-12

- **Plugins** — a plugin is one folder in `plugins/` and ships inside the release: app handles, functions the agent calls from `satura_exec`, a panel in the New session menu, C# that goes into the project's editor, and a page of the agent guide. How to write one is in `CONTRIBUTING.md`.
- **Free Assets** — the first plugin. Search CC0 models, materials and HDRIs from Poly Haven and ambientCG in a panel, or let the agent call `assets.search` and `assets.import`. Each import gets materials built for the project's render pipeline (URP or Built-in), a prefab that sits on the ground, an optional skybox, and a credit line in `Assets/ThirdParty/CREDITS.md`.

## 3.0.5 — 2026-11-11

- **Open any folder from the phone** — Satura Remote browses and opens folders anywhere on the desktop, the same as the desktop app, not only inside the home folder and on external drives. The folder list has a Computer entry for the top of the disk.
- **Multi-line phone composer** — the phone composer writes multi-line text, and Claude's input on the desktop grows with it.
- **Phone stream stays smooth** — Scene and Game no longer drop to 5 fps on the phone after the desktop app has been running for hours: the Mac-side encoder kept two process clocks that drift apart. A still picture now goes out at about 35 fps instead of 5, and a frame rate you set lower yourself is kept.

## 3.0.4 — 2026-11-10

- **Phone terminal input** — paste fills the composer, multi-line sends use bracketed paste, and while a menu is open the phone shows arrow keys and Enter instead of option chips.
- **Tuner** — drag to resize the staging panel; on Windows the editor stays fast while a Tuner is open.
- **Reports** — staging runs report their length in game seconds, and the player bar keeps the frame counter and timecode whole in narrow players.
- **Handles** — `ui.mouse` drives the window with real mouse and keyboard input.
- 3.0.3 was never published; its changes are in 3.0.4.

## 3.0.2 — 2026-11-10

- **Windows terminals** — `conpty.dll` ships with the rebuilt node-pty, so terminals start on Windows.
- **Phone tabs** — tabs light up on the open phone instead of sending notifications.
- **Fixes** — hot reload reads the `SATURA_SPACE` define from `Assets/csc.rsp`, the frame rate readout is measured under the new cap, a scenario that fails on its first frame keeps its video, Drift brings the Unity Player tab forward before pointing at it, and a project that is not a git repository says so plainly.
- **Handles** — `remote.controls` and `remote.gameInput` ship in release builds.
- **Security** — minimatch is overridden to 11.0.1 (GHSA-g3hv-75wg-m249).

## 3.0.1 — 2026-11-09

- **Phone app check** — the desktop checks the phone app it serves against its GitHub build attestation, so the phone runs exactly what CI built from public `main`.

## 3.0.0 — 2026-11-09

- First open-source release.
