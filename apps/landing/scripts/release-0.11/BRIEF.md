# The 0.11.0 release film — brief

A 30.5 s, 1080p30 film for v0.11.0, zh and en. It keeps the 0.10.0 film's form (`../release-0.10`): the release and its
highlights, the reel's mascots with the app's surfaces redrawn, 30.5 s landscape, film + share covers (README and site
untouched). Nothing is captured: every surface is drawn in `film.js`, truth-checked against `apps/desktop-nsh/app/src`.

The cast, sprites and music are the reel's (`../reel`), and the renderer/cover/mixer are `../release/{render.mjs,cover.mjs,mix.py}`
unchanged, keeping the exact 120 BPM bar boundaries (`4, 10, 14, 19, 24, 26.5`, URL hit at `28.0`).

## Storyboard (120 BPM, a bar every 2 s; final hit at 28.0)

| Time | Beat | Music | Picture | Truth check |
| --- | --- | --- | --- | --- |
| 0–4 | 0.11.0 | bars 0–1 | `0.10.0` shakes and rolls to `0.11.0` on the 2.0 downbeat; 「14 项更新」/"14 updates"; three platform chips from `strings.js` `platforms`. Mochi and Pudding cheer | 14 bullet entries under `## 0.11.0` in `CHANGELOG.md` and `CHANGELOG.zh.md` |
| 4–10 | Local-first integrated mail client | bars 2–4 | Mac window in the **Mail** tab (`邮箱` / `Mail`, Tools unread badge). Three-pane workbench: mailbox sidebar (`所有收件箱` / `All Inboxes` expanded with Gmail & iCloud, `VIP`, `旗标邮件` / `Flagged`, `稍后提醒` / `Remind Me`), thread list with 7-color flag dot & unread indicator, and message reader with **S/MIME signature valid** badge, blocked remote-images privacy banner, and action bar. Pointer clicks **`引用到对话`** / **`Quote in Chat`**, popping the confirmation toast and quote chip. Pudding presents | `m/copy/mail.ts`, `MailPane.tsx`, `MailSidebar.tsx`, ADR 0125 |
| 10–14 | Bot & project mail access + approval card (breakdown) | bars 13, 18 | Mac window under soft dusk. Left card: per-account **`Bot 与项目权限`** / **`Bot & Project Access`** panel (default off, scoped read + compose grants). Right card: hash-checked **`等你批准的邮件操作`** / **`Mail actions waiting for you`** send approval card showing recipients, attachment, body preview, and link check. Pointer clicks **`批准`** / **`Approve`**, flipping the card to approved and revealing the external-mail tainting shield strip. Reviewer inspects and nods | `m/copy/mail.ts`, `MailAccountAccessModal.tsx`, ADR 0126 |
| 14–19 | Phone: E2EE Mail & Live pages list | bars 19–21 | Portrait phone (`412 × 892` at `0.88×`): integrated **Mail** over remote E2EE (`所有收件箱` / `All Inboxes` with Gmail + iCloud counts and threads); tap opens the **Mailboxes** bottom sheet (`所有收件箱`, `VIP`, `旗标邮件`, `稍后提醒`), closes it, then taps into the phone **Live pages** list (`可接回` / `Reattach` & `已关闭` / `Closed`). Mochi points | `m/copy/mail.ts`, `MailMobilePage.tsx`, `ce255e30` (ADR 0120 addendum 4) |
| 19–24 | Privacy, notifications, app-data guard & NSH 0.11.0 | bars 21–24 | Mac window with two tabs. Tab 1 shows three cards: per-account mail notifications (all / VIP / off, Gotify deep-link, quiet hours, clean Dock badge), app-data guard (blocks API token, `mail.sqlite`, attachments & S/MIME files in any mode), and isolated `--mail-sync` + offline CSP + macOS `mailto:`/`.eml` handler. Pointer switches to Tab 2 showing the **NSH 0.11.0** upgrade (widening desktop dropdowns, Windows spell check), narrow-column file chip truncation (`…_neighbors.go:33`), and staged Git counts + composer shortcuts + macOS native video fullscreen. Pudding and Reviewer cheer | `CHANGELOG.md`, `ceb08b42`, `afad8a16`, `f50ca797`, `42921041`, `88a09d6f`, `992f8f9c` |
| 24–26.5 | And more | bars 24–25 | Six chips: One-click Google OAuth2 & major mail presets · Undo send, Send later, rules & S/MIME · Phone live pages list & source-pane open · Narrow-column chip truncation & Esc bottom-sheet close · Sidebar staged Git count & macOS video fullscreen · Local runtime requests past 10 s no longer cut off. All three cheer | Matching items in `CHANGELOG.md` / `CHANGELOG.zh.md` |
| 26.5–30.5 | The mark | bar 47, ring-out | Mochi and Pudding become the mark; `Deskfolk 0.11.0`, tagline, `下载 0.11.0` / `Download 0.11.0` + URL on 28.0, fine print | Same end card structure as 0.10.0 |

## Build

```
apps/landing/scripts/release-0.11/build.sh zh
apps/landing/scripts/release-0.11/build.sh en
```
