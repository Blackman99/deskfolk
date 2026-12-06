# Vendored crates

Copies of crates.io crates the desktop shell builds with a change of ours, wired in by
`[patch.crates-io]` in `apps/desktop-nsh/Cargo.toml`. Each is the published crate as it is, plus the
patches in `patches/` (applied, and kept here to say what changed and to apply again).

| Crate | Version | Licence | Patches | Why |
|---|---|---|---|---|
| `nsh-platform-macos` | 0.8.0 (the `=0.8.0` pin of every `nsh-*`) | Apache-2.0 | `0001-raster-pool.patch` | The pool of text surfaces kept 48–64 MiB of IOSurfaces whatever was on screen; capped at 8 MiB (ADR 0107 addendum 84). |

When NSH moves to a newer release: copy the new `nsh-platform-macos` from the cargo registry over
`nsh-platform-macos/`, apply each patch with `patch -p1 -d nsh-platform-macos < patches/<patch>`
(dropping a patch the release made unnecessary, and this crate with it once none is left), and run
the shell's checks. `cargo` refuses a `[patch]` whose version no longer matches the pin, so a
forgotten copy shows at once.
