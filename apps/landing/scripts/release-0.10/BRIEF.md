# The 0.10.0 release film — brief

A 30.5 s, 1080p30 film for v0.10.0, zh and en. It keeps the 0.9.0 film's form (`../release-0.9`): the release and its
highlights, the reel's mascots with the app's surfaces redrawn, 30.5 s landscape, film + share covers (README and site
untouched). Nothing is captured: every surface is drawn in `film.js`, truth-checked against `apps/desktop-nsh/app/src`.

The cast, sprites and music are the reel's (`../reel`), and the renderer/cover/mixer are `../release/{render.mjs,cover.mjs,mix.py}`
unchanged, keeping the exact 120 BPM bar boundaries (`4, 10, 14, 19, 24, 26.5`, URL hit at `28.0`).

## Storyboard (120 BPM, a bar every 2 s; final hit at 28.0)

| Time | Beat | Music | Picture | Truth check |
| --- | --- | --- | --- | --- |
| 0–4 | 0.10.0 | bars 0–1 | `0.9.1` shakes and rolls to `0.10.0` on the 2.0 downbeat; 「12 项更新」/"12 updates"; three platform chips from `strings.js` `platforms`. Mochi and Pudding cheer | 12 bullet entries under `## 0.10.0` in `CHANGELOG.md` and `CHANGELOG.zh.md` |
| 4–10 | Built-in Model Endpoint runner & Plan Mode | bars 2–4 | Mac window in a `模型端点` / `Model Endpoint` project session (no external CLI). Header shows `DeepSeek › deepseek-reasoner › 高思考` cascading picker + active `计划模式` (`Shift+Tab`) pill. Read-only inspection calls (`read_file`, `grep`) lead to the `计划等你批准` / `A plan for you to approve` card. Pointer clicks `批准，开始做` / `Approve and start`, card turns approved, `edit_file` starts running, and the spend/cache pill appears. Pudding presents | `m/copy/project.ts`, ADR 0124, `ce020b35` |
| 10–14 | OpenCode, ZCode & Completions (breakdown) | bars 13, 18 | Mac window under soft dusk. Project runner cards show **OpenCode** (`AGENTS.md` + skills), **ZCode** (local ACP bridge), and **Model Endpoint** (any API endpoint / Ollama). Pointer selects OpenCode, lighting up the completions compatibility strip: `reasoning_content` multi-hop carry · DeepSeek `prompt_cache_hit_tokens` · Gemini `thought_signature` · auto `reasoning_effort` downgrade. Reviewer inspects and nods | `m/copy/project.ts`, `m/copy/routes.ts`, ADR 0123, `4ac30983`, `34c9ecde` |
| 14–19 | Phone: Endpoint picker & FTS5 paginated search | bars 19–21 | Portrait phone (`412 × 892` at `0.88×`): Model Endpoint project session; tap opens the cascading **Endpoint → Model → Thinking level** bottom sheet, then switches to **Global Search** (`FTS5 trigram`) showing instant paginated results (`200 条/页` / `200 per page`) with load-more cursor. Mochi points | `m/copy/project.ts`, `CHANGELOG.md`, `837dbe27` |
| 19–24 | Faster daemon, leaner snapshots & NSH 0.10.0 | bars 21–24 | Mac window with two tabs. Tab 1 shows real-data (53k messages, 650 MB DB) before/after bars: DB reopen `96 ms → 27 ms (-72%)`, message event delta index `188 µs → 57 µs (-70%)`, skill bodies out of snapshots `-211 KB`, plus pills (`FTS5 trigram`, `120 ms 流式合并`, `mimalloc`). Pointer switches to Tab 2 showing the **NSH 0.10.0** upgrade (upstream list-overlap fix, Escape straight through tooltips), focused new-tab live pages, and instant project-session opening. Pudding and Reviewer cheer | `CHANGELOG.md`, `ef05a52d`, `374eb13c`, `3077979b`, `f8bee569` |
| 24–26.5 | And more | bars 24–25 | Six chips: OpenCode & ZCode project sessions (ACP) · Live pages default to focused new tab & image lightbox · `file://` links & line-anchored paths open artifacts · Instant project-session open with loading states · Grok account-switch usage & expired window fixes · Windows full-screen hi-res image decode. All three cheer | Matching items in `CHANGELOG.md` / `CHANGELOG.zh.md` |
| 26.5–30.5 | The mark | bar 47, ring-out | Mochi and Pudding become the mark; `Deskfolk 0.10.0`, tagline, `下载 0.10.0` / `Download 0.10.0` + URL on 28.0, fine print | Same end card structure as 0.9.0 |

## Build

```
apps/landing/scripts/release-0.10/build.sh zh
apps/landing/scripts/release-0.10/build.sh en
```
