# The 0.9.0 release film — brief

A 30.5 s, 1080p30 film for v0.9.0, zh and en. It keeps the 0.8.0 film's form (`../release-0.8`): the release and its
highlights, the reel's mascots with the app's surfaces redrawn, 30.5 s landscape, film + share covers (README and site
untouched). Nothing is captured: every surface is drawn in `film.js`, truth-checked against `apps/desktop-nsh/app/src`.

The cast, sprites and music are the reel's (`../reel`), and the renderer/cover/mixer are `../release/{render.mjs,cover.mjs,mix.py}`
unchanged, keeping the exact 120 BPM bar boundaries (`4, 10, 14, 19, 24, 26.5`, URL hit at `28.0`).

## Storyboard (120 BPM, a bar every 2 s; final hit at 28.0)

| Time | Beat | Music | Picture | Truth check |
| --- | --- | --- | --- | --- |
| 0–4 | 0.9.0 | bars 0–1 | `0.8.0` shakes and rolls to `0.9.0` on the 2.0 downbeat; 「17 项更新」/"17 updates"; three platform chips from `strings.js` `platforms`. Mochi and Pudding cheer | 17 `###` sections in `CHANGELOG.md` and `CHANGELOG.zh.md` under `## 0.9.0` |
| 4–10 | Live pages on desktop | bars 2–4 | Mac window with collapsible In-progress live strip and split-scroll Bots/Projects sidebar. Active tab is a native `活页` / `Live page` (`copy/livepage.ts`) with terminal-style head (`来自「…」` / `From “…”`, `结束` / `End`), designed page head (`更新于 1 分钟前`, `刷新`), 3-up metrics strip with deltas, bar chart & progress steps, and structured table. Pointer right-clicks a block and clicks `引用到输入框` / `Quote in the composer`, showing the quoted block toast; then opens `活页` / `Live pages` reattach popover (`可接回` / `已关闭`). Pudding presents | `m/copy/livepage.ts`, `m/copy/sidebar.ts`, `ui/livepage/` |
| 10–14 | Right-click Translate (breakdown) | bars 13, 18 | Mac window in a Bot conversation; room dims softly. Selected words trigger the right-click menu with `翻译` / `Translate` (`copy/translate.ts`). Pointer clicks it, opening the movable, resizable, full-screenable floating translation card showing translated text, `由 … 翻译` / `Translated by …`, `复制译文` / `Copy translation`, and the `设置 › 模型 › 翻译` pill. The Reviewer inspects and nods | `m/copy/translate.ts`, `m/copy/builtin-models.ts`, `ui/chat/` |
| 14–19 | Responsive live pages on phone | bars 19–21 | Portrait phone (`412 × 892` at `0.88×`): live page rendered as adaptive cards with finger-sized filter chips and `排序与筛选` / `Sort and filter` button; tap opens the Sort and filter bottom sheet (`排序`, `筛选`, `完成`). Next, tapping a card opens its row detail with `返回列表` / `Back to list`, native form controls (switch, slider, segmented) and `引用到输入框` / `Quote to composer`; tapping Quote tucks the page away into the phone composer pill. Mochi points | `m/copy/livepage.ts`, `ui/livepage/` |
| 19–24 | Leaner memory & project/sidebar upgrades | bars 21–24 | Mac window with split-scroll sidebar & unread badges on in-progress rows and folded headers. Tab 1 shows before/after 0.9.0 memory & responsiveness benchmarks (80 switches 1.6 GB → 420 MB, 800-line run 480 MB → 190 MB, text/syntax caches 89 MB → 19 MB, coalesced background batching). Pointer switches to Tab 2 showing inline message editing in project sessions, cascading `TunePicker`, and automatic Antigravity session cleanup. Pudding and the Reviewer cheer | `CHANGELOG.md`, `m/copy/sidebar.ts`, `ui/chat/ProjectChat.tsx`, `ui/chat/TunePicker.tsx` |
| 24–26.5 | And more | bars 24–25 | Six chips: opt-in offline isolated HTML live pages (Mac) · edit sent user messages in project sessions · collapsible live strip & split-scroll sidebar · unified cascading TunePicker everywhere · auto-clean app-opened Antigravity sessions · `pnpm dev --lean` lean development builds. All three cheer | Matching sections in `CHANGELOG.md` / `CHANGELOG.zh.md` |
| 26.5–30.5 | The mark | bar 47, ring-out | Mochi and Pudding become the mark; `Deskfolk 0.9.0`, tagline, `下载 0.9.0` / `Download 0.9.0` + URL on 28.0, fine print | Same end card structure as 0.8.0 |

## Build

```
apps/landing/scripts/release-0.9/build.sh zh
apps/landing/scripts/release-0.9/build.sh en
```
