# The 0.8.0 release film — brief

A 30.5 s, 1080p30 film for v0.8.0, zh and en. It keeps the 0.7.0 film's form (`../release-0.7`): the release and its
highlights, the reel's mascots with the app's surfaces redrawn, 30.5 s landscape, film + share covers (README and site
untouched). Nothing is captured: every surface is drawn in `film.js`, truth-checked against `apps/desktop-nsh/app/src`.

The cast, sprites and music are the reel's (`../reel`), and the renderer/cover/mixer are `../release/{render.mjs,cover.mjs,mix.py}`
unchanged, keeping the exact 120 BPM bar boundaries (`4, 10, 14, 19, 24, 26.5`, URL hit at `28.0`).

## Storyboard (120 BPM, a bar every 2 s; final hit at 28.0)

| Time | Beat | Music | Picture | Truth check |
| --- | --- | --- | --- | --- |
| 0–4 | 0.8.0 | bars 0–1 | `0.7.0` shakes and rolls to `0.8.0` on the 2.0 downbeat; 「25 项更新」/"25 updates"; three platform chips from `strings.js` `platforms`. Mochi and Pudding cheer | 25 `###` sections in `CHANGELOG.md` and `CHANGELOG.zh.md` under `## 0.8.0` |
| 4–10 | WebView & File drop Browse | bars 2–4 | Mac window with sidebar showing persistent Git status badges on project rows. Starts on the built-in native `网页` / `Web page` tab (`copy/pane.ts`) with address bar, navigation controls, and find-in-page bar; pointer switches to `文件投送` / `File drop` (`copy/filedrop.ts`) in `归类` / `Browse` mode showing category chips (`全部 / 图片 / 文件 / 链接 / 文字`), device filter, image gallery, and clicking `交给 Bot…` / `Send to Bot…` to open the Bot picker. Pudding presents | `m/copy/pane.ts`, `m/copy/filedrop.ts`, `ui/filedrop/FileDropPane.tsx`, `ui/web/WebPane.tsx` |
| 10–14 | Finer engines & undo (breakdown) | bars 13, 18 | Mac window in Roles › Engine (`copy/playbooks.ts`); room dims softly. Shows `追加引擎守则（推荐）` / `Appended engine rules (recommended)` (`system_append`), custom steps (`command_regex`, `autofix`, `max_retries`, `ask_approval`), and a Bot `propose_playbook_edit` approval card with diff details. Pointer approves the proposal, incrementing the revision and revealing one-click `撤销上一版` / `Undo latest` with per-field change summary. The Reviewer inspects and nods | `m/copy/playbooks.ts`, `ui/playbooks/` |
| 14–19 | Phone Git, Files tab & HEVC screen | bars 19–21 | Portrait phone (`412 × 892` at `0.88×`): project session Git & GitHub view (`?s=<id>&o=git`) showing a PR with an inline image and sticky `引用到输入框` / `Quote to composer` bar; tap opens the tree-structured Repo → Worktree sheet. Next, tap the 4th bottom-bar entry `文件` / `Files` with unread badge to open mobile File drop Browse (`发送照片` / `发送文件`). Finally, `Mac 屏幕` / `Mac screen` streaming via HEVC hardware video v2 with the floating live HUD (`HEVC · 60 fps · 14 ms · 直连`). Mochi points | `m/copy/git.ts`, `m/copy/filedrop.ts`, `m/copy/screen.ts`, `m/copy/sidebar.ts` |
| 19–24 | Style presets & card-by-card Usage | bars 21–24 | Mac window opens `设置 › 界面 › 样式` / `Settings › Interface › Style` (`copy/ui.ts`): four fixed choices (Corners, Shadows, Conversation width, Font); clicking Rounder & Flat updates the live preview card at once. Pointer switches to `用量` / `Usage` (`copy/usage.ts`): header keeps the unified animated `用量挂件` / `Usage widget` switch always available, while cards load progressively (spinner card resolves into live quota bars). Pudding and the Reviewer cheer | `m/copy/ui.ts`, `m/copy/usage.ts`, `ui/settings/InterfaceTab.tsx`, `ui/usage/UsagePane.tsx` |
| 24–26.5 | And more | bars 24–25 | Six chips: self-hosted Gotify & project notifications · drag-reorder sidebar & persistent Git badges · GitHub issue/PR images inline · Antigravity `/` commands on demand · shared-memory Rust VT & DaemonHub · NSH 0.8.0 & blurred dialog scrims. All three cheer | Matching sections in `CHANGELOG.md` / `CHANGELOG.zh.md` |
| 26.5–30.5 | The mark | bar 47, ring-out | Mochi and Pudding become the mark; `Deskfolk 0.8.0`, tagline, `下载 0.8.0` / `Download 0.8.0` + URL on 28.0, fine print | Same end card structure as 0.7.0 |

## Build

```
apps/landing/scripts/release-0.8/build.sh zh
apps/landing/scripts/release-0.8/build.sh en
```
