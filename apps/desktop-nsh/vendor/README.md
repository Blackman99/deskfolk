# Vendored crates

Copies of crates.io crates the desktop shell builds with a change of ours, wired in by
`[patch.crates-io]` in `apps/desktop-nsh/Cargo.toml`. Each is the published crate as it is, plus the
patches in `patches/` (applied, and kept here to say what changed and to apply again).

| Crate | Version | Licence | Patches | Why |
|---|---|---|---|---|
| `nsh-platform-macos` | 0.11.0 (the `=0.11.0` pin of every `nsh-*`) | Apache-2.0 | `0001-raster-pool.patch`, `0003-skip-eager-warm-web.patch`, `0005-macos-live-resize-end-retry.patch`, `0006-macos-video-fullscreen.patch` | Caps the text IOSurface reuse pool at 2 MiB (4 per size), does not dlopen WebKit eagerly (`warm_web_later`) at startup, retries `live_resize(false)` when the mounter is borrowed so the end of a live resize is not lost, and turns on `AVPlayerView`'s native full-screen button (`showsFullScreenToggleButton`) for videos with visual frames. |
| `nsh-platform-windows` | 0.11.0 (the `=0.11.0` pin of every `nsh-*`) | Apache-2.0 | `0002-windows-image-layout-animation.patch` | `transition::frame_changed` restores the old frame until the first tick, so `image::resized` read the thumbnail size and left layout-animated full-screen images permanently blurry. |

Dropped at 0.10.0, which has them upstream: the `nsh-core` copy and its `0004-list-measure-free-own-cells.patch` (longbridge/nsh #6083, #6041, #6228; `host/tests/list_resize_overlap.rs` passes on the stock crate), and the `placed_once` half of the macOS live-resize patch (#4250).

When NSH moves to a newer release: copy each patched crate from the cargo registry over
`<crate>/`, apply each patch with `patch -p1 -d <crate> < patches/<patch>`
(dropping a patch the release made unnecessary, and the crate with it once none is left), and run
the shell's checks. `cargo` refuses a `[patch]` whose version no longer matches the pin, so a
forgotten copy shows at once.
