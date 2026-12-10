# Vendored crates

Copies of crates.io crates the desktop shell builds with a change of ours, wired in by
`[patch.crates-io]` in `apps/desktop-nsh/Cargo.toml`. Each is the published crate as it is, plus the
patches in `patches/` (applied, and kept here to say what changed and to apply again).

| Crate | Version | Licence | Patches | Why |
|---|---|---|---|---|
| `nsh-platform-macos` | 0.8.0 (the `=0.8.0` pin of every `nsh-*`) | Apache-2.0 | `0001-raster-pool.patch`, `0003-skip-eager-warm-web.patch` | Caps text IOSurface reuse pool to 2 MiB (4 per size) and avoids eagerly dlopening WebKit (`warm_web_later`) at startup since Deskfolk manages WebKit lazily in `deskfolk-native-web`. |
| `nsh-platform-windows` | 0.8.0 (the `=0.8.0` pin of every `nsh-*`) | Apache-2.0 | `0002-windows-image-layout-animation.patch` | `transition::frame_changed` restores the old frame until the first tick, so `image::resized` read the thumbnail size and left layout-animated full-screen images permanently blurry. |

When NSH moves to a newer release: copy each patched crate from the cargo registry over
`<crate>/`, apply each patch with `patch -p1 -d <crate> < patches/<patch>`
(dropping a patch the release made unnecessary, and the crate with it once none is left), and run
the shell's checks. `cargo` refuses a `[patch]` whose version no longer matches the pin, so a
forgotten copy shows at once.
