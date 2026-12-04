//! The emulator NSH's own `Terminal` (`nsh/base`) runs on for the runtime's terminals: NSH's
//! `VtEmulator`, as the runtime's terminals need it ([`RuntimeEmulator`]):
//!
//! - It never answers the program's queries (the cursor's position, the device's attributes). The
//!   runtime's screen (`apps/daemon/src/terminal-screen.ts`) answers those for every pane at once,
//!   and a pane that answered too would type a second answer into the program; `Terminal` sends its
//!   emulator's answers through `onData`, with the keys, where TSX cannot tell them apart.
//! - Its colours follow the app's interface (`palette.rs` over NSH's active design tokens): the
//!   default text takes `--ink`, an inverse cell's default ground takes `--pane`, and the sixteen
//!   ANSI colours are picked for whether the effective pane ground is dark. `Terminal` itself has
//!   VS Code's sixteen and the theme's foreground.
//!
//! TSX puts the terminal inside [`RuntimeTerminals`], which hands this emulator to the terminals
//! below it and leaves the ground to its parent (so a docked pane's glass card or a custom
//! `--pane` shows through).

use std::cell::{Cell, RefCell};

use nsh_base::{
    TerminalColor, TerminalCursor, TerminalEmulator, TerminalEmulatorEvent, TerminalEmulatorFactory, TerminalLine,
    TerminalModes, TerminalSize, TerminalStyle,
};
use nsh_core::{element::Tokens, prelude::*};

use crate::palette::{Palette, Rgb};
#[cfg(not(target_arch = "wasm32"))]
use crate::shm_terminal::ShmTerminalReader;

/// `E` as the runtime's terminals show it: its replies to the program dropped (the title and the
/// bell kept), its lines in the app's palette for the appearance `dark` holds.
pub struct RuntimeEmulator<E> {
    inner: E,
    dark: Memo<bool>,
}

impl<E> RuntimeEmulator<E> {
    pub fn new(inner: E, dark: Memo<bool>) -> Self {
        Self { inner, dark }
    }
}

fn rgb_of((r, g, b): Rgb) -> TerminalColor {
    TerminalColor::Rgb(r, g, b)
}

fn token_rgba(tokens: &Tokens, name: &str, dark: bool) -> Option<(Rgb, f32)> {
    let color = tokens.color(name)?;
    let hsla = if dark { color.dark } else { color.light };
    let packed = nsh_core::Color::from(hsla).0;
    Some((((packed >> 24) as u8, (packed >> 16) as u8, (packed >> 8) as u8), hsla.a))
}

fn luminance((r, g, b): Rgb) -> f32 {
    let linear = |channel: u8| {
        let s = channel as f32 / 255.0;
        if s <= 0.04045 { s / 12.92 } else { ((s + 0.055) / 1.055).powf(2.4) }
    };
    0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

/// The terminal's palette under `tokens` in appearance `dark`: `--ink` and `--pane` from the
/// active theme (so interface-profile token overrides apply live), with the sixteen ANSI colours
/// picked for whether the effective pane ground is dark.
pub fn palette_with_tokens(dark: bool, tokens: &Tokens) -> Palette {
    let pane = token_rgba(tokens, "pane", dark);
    let effective_dark = match pane {
        Some((rgb, alpha)) if alpha >= 0.5 => luminance(rgb) < 0.2,
        _ => dark,
    };
    let mut palette = Palette::new(effective_dark);
    if let Some((fg, alpha)) = token_rgba(tokens, "ink", dark) && alpha > 0.0 {
        palette.foreground = fg;
    }
    if let Some((bg, alpha)) = pane && alpha >= 0.5 {
        palette.background = bg;
    }
    palette
}

/// `style` in `palette`: the sixteen ANSI colours as the palette has them (the cube, the greys and
/// 24-bit colours stay as asked), text with no colour in the palette's ink, and an inverse cell with
/// no ground on the palette's ground, so that swapped it reads as the palette's ink.
pub fn recolour(style: TerminalStyle, palette: &Palette) -> TerminalStyle {
    let ansi = |color: Option<TerminalColor>| match color {
        Some(TerminalColor::Indexed(index)) if index < 16 => Some(rgb_of(palette.ansi(index))),
        other => other,
    };
    let mut out = style;
    out.fg = ansi(style.fg).or(Some(rgb_of(palette.foreground)));
    out.bg = ansi(style.bg);
    if style.inverse && out.bg.is_none() {
        out.bg = Some(rgb_of(palette.background));
    }
    out
}

/// Drops the program's replies from `events`.
fn without_replies(mut events: Vec<TerminalEmulatorEvent>) -> Vec<TerminalEmulatorEvent> {
    events.retain(|event| !matches!(event, TerminalEmulatorEvent::Reply(_)));
    events
}

impl<E: TerminalEmulator> TerminalEmulator for RuntimeEmulator<E> {
    fn feed(&mut self, bytes: &[u8]) {
        self.inner.feed(bytes);
    }

    fn resize(&mut self, size: TerminalSize) {
        self.inner.resize(size);
    }

    fn line_count(&self) -> usize {
        self.inner.line_count()
    }

    /// Read where `Terminal` draws a row, so the row follows the appearance and active theme tokens
    /// (`dark` and `tokens()` are tracked).
    fn line(&self, index: usize) -> TerminalLine {
        let dark = self.dark.get();
        let tokens = nsh_core::element::tokens();
        let palette = palette_with_tokens(dark, &tokens);
        let mut line = self.inner.line(index);
        for run in &mut line.runs {
            run.style = recolour(run.style, &palette);
        }
        line
    }

    fn cursor(&self) -> Option<TerminalCursor> {
        self.inner.cursor()
    }

    fn cursor_position(&self) -> TerminalCursor {
        self.inner.cursor_position()
    }

    fn take_events(&mut self) -> Vec<TerminalEmulatorEvent> {
        without_replies(self.inner.take_events())
    }

    fn modes(&self) -> TerminalModes {
        self.inner.modes()
    }
}

/// Lazily-backed terminal emulator: on desktop, reads straight from the daemon's shared-memory
/// grid when `shm_path` is provided (allocating no local VT engine at all), and falls back to
/// constructing `E` on the first non-empty `feed` otherwise (remote, web, or older daemon).
struct HybridEmulator<E> {
    #[cfg(not(target_arch = "wasm32"))]
    shm_path: Memo<Option<SharedString>>,
    #[cfg(not(target_arch = "wasm32"))]
    shm: RefCell<Option<ShmTerminalReader>>,
    fallback: RefCell<Option<E>>,
    size: Cell<TerminalSize>,
    scrollback: usize,
    make_fallback: fn(TerminalSize, usize) -> E,
}

impl<E: TerminalEmulator> HybridEmulator<E> {
    fn new(
        size: TerminalSize,
        scrollback: usize,
        #[cfg(not(target_arch = "wasm32"))] shm_path: Memo<Option<SharedString>>,
        make_fallback: fn(TerminalSize, usize) -> E,
    ) -> Self {
        Self {
            #[cfg(not(target_arch = "wasm32"))]
            shm_path,
            #[cfg(not(target_arch = "wasm32"))]
            shm: RefCell::new(None),
            fallback: RefCell::new(None),
            size: Cell::new(size),
            scrollback,
            make_fallback,
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn ensure_shm(&self, reactive: bool) -> bool {
        let want = if reactive { self.shm_path.get() } else { self.shm_path.get_untracked() };
        let Some(path) = want.filter(|p| !p.is_empty()) else {
            self.shm.borrow_mut().take();
            return false;
        };
        let mut slot = self.shm.borrow_mut();
        if let Some(existing) = slot.as_ref()
            && existing.path() == path.as_ref()
        {
            return true;
        }
        match ShmTerminalReader::open(path.as_ref()) {
            Some(reader) => {
                *slot = Some(reader);
                // Release any fallback emulator if we switched onto shared memory.
                self.fallback.borrow_mut().take();
                true
            }
            None => {
                *slot = None;
                false
            }
        }
    }

    #[cfg(target_arch = "wasm32")]
    fn ensure_shm(&self, _reactive: bool) -> bool {
        false
    }
}

impl<E: TerminalEmulator> TerminalEmulator for HybridEmulator<E> {
    fn feed(&mut self, bytes: &[u8]) {
        if self.ensure_shm(false) || bytes.is_empty() {
            return;
        }
        let mut fb = self.fallback.borrow_mut();
        let emu = fb.get_or_insert_with(|| (self.make_fallback)(self.size.get(), self.scrollback));
        emu.feed(bytes);
    }

    fn resize(&mut self, size: TerminalSize) {
        self.size.set(size);
        if let Some(emu) = self.fallback.borrow_mut().as_mut() {
            emu.resize(size);
        }
    }

    fn line_count(&self) -> usize {
        #[cfg(not(target_arch = "wasm32"))]
        if self.ensure_shm(true)
            && let Some(reader) = self.shm.borrow_mut().as_mut()
        {
            return reader.line_count(self.size.get().rows as usize);
        }
        if let Some(emu) = self.fallback.borrow().as_ref() {
            emu.line_count()
        } else {
            self.size.get().rows as usize
        }
    }

    fn line(&self, index: usize) -> TerminalLine {
        #[cfg(not(target_arch = "wasm32"))]
        if self.ensure_shm(true)
            && let Some(reader) = self.shm.borrow_mut().as_mut()
        {
            return reader.line(index);
        }
        if let Some(emu) = self.fallback.borrow().as_ref() {
            emu.line(index)
        } else {
            TerminalLine::default()
        }
    }

    fn cursor(&self) -> Option<TerminalCursor> {
        #[cfg(not(target_arch = "wasm32"))]
        if self.ensure_shm(true)
            && let Some(reader) = self.shm.borrow_mut().as_mut()
        {
            return reader.cursor();
        }
        self.fallback.borrow().as_ref().and_then(|emu| emu.cursor())
    }

    fn cursor_position(&self) -> TerminalCursor {
        #[cfg(not(target_arch = "wasm32"))]
        if self.ensure_shm(true)
            && let Some(reader) = self.shm.borrow_mut().as_mut()
        {
            return reader.cursor_position();
        }
        self.fallback
            .borrow()
            .as_ref()
            .map_or_else(TerminalCursor::default, |emu| emu.cursor_position())
    }

    fn take_events(&mut self) -> Vec<TerminalEmulatorEvent> {
        if self.ensure_shm(false) {
            return Vec::new();
        }
        self.fallback
            .borrow_mut()
            .as_mut()
            .map_or_else(Vec::new, |emu| emu.take_events())
    }

    fn modes(&self) -> TerminalModes {
        #[cfg(not(target_arch = "wasm32"))]
        if self.ensure_shm(false)
            && let Some(reader) = self.shm.borrow_mut().as_mut()
        {
            return reader.modes();
        }
        self.fallback
            .borrow()
            .as_ref()
            .map_or_else(TerminalModes::default, |emu| emu.modes())
    }
}

/// The props of [`RuntimeTerminals`].
#[derive(Clone, PartialEq, Props)]
pub struct RuntimeTerminalsProps {
    /// Shown on the dark ground: the palette's dark colours.
    pub dark: Prop<bool>,
    /// Optional shared-memory grid path published by the local daemon (`libdeskfolk_vt_shm`).
    /// When set on desktop, `Terminal` renders directly from shared pages with no local VT engine.
    #[prop(default)]
    pub shm_path: Prop<Option<SharedString>>,
    /// The terminals (and whatever holds them).
    pub children: Prop<Children>,
}

/// The emulator under [`RuntimeEmulator`]: Ghostty's on the desktops when the crate is built with
/// the `ghostty` feature (`ghostty.rs`), else NSH's own.
#[cfg(all(feature = "ghostty", not(target_arch = "wasm32")))]
fn emulator(size: TerminalSize, scrollback: usize) -> crate::ghostty::GhosttyEmulator {
    crate::ghostty::GhosttyEmulator::new(size, scrollback)
}

#[cfg(not(all(feature = "ghostty", not(target_arch = "wasm32"))))]
fn emulator(size: TerminalSize, scrollback: usize) -> nsh_base::VtEmulator {
    nsh_base::VtEmulator::new(size, scrollback)
}

/// Gives the `Terminal`s below it the runtime's emulator ([`RuntimeEmulator`] over shared memory
/// when `shmPath` is set, else Ghostty's or `VtEmulator`); fills its parent and leaves the ground
/// to it (solid `bg-pane`, custom `--pane`, or a docked card's frosted/clear glass).
#[component]
pub fn RuntimeTerminals(props: RuntimeTerminalsProps, _cx: Scope<NoEvent>) -> impl IntoElement {
    let dark = computed(move || props.dark.get());
    #[cfg(not(target_arch = "wasm32"))]
    let shm_path = computed(move || props.shm_path.get());
    provide_context(TerminalEmulatorFactory::new(move |size, scrollback| {
        #[cfg(not(target_arch = "wasm32"))]
        let hybrid = HybridEmulator::new(size, scrollback, shm_path, emulator);
        #[cfg(target_arch = "wasm32")]
        let hybrid = HybridEmulator::new(size, scrollback, emulator);
        Box::new(RuntimeEmulator::new(hybrid, dark))
    }));
    view().flex_1().min_h(px(0.0)).child(props.children)
}

#[cfg(test)]
mod tests {
    use super::{palette_with_tokens, recolour, without_replies};
    use crate::palette::Palette;
    use nsh_base::{TerminalColor, TerminalEmulator, TerminalEmulatorEvent, TerminalSize, TerminalStyle, VtEmulator};
    use nsh_core::element::{AdaptiveColor, Tokens};

    fn style(fg: Option<TerminalColor>, bg: Option<TerminalColor>, inverse: bool) -> TerminalStyle {
        let mut s = TerminalStyle::default();
        s.fg = fg;
        s.bg = bg;
        s.inverse = inverse;
        s
    }

    #[test]
    fn the_programs_queries_go_unanswered_and_its_title_and_bell_come_through() {
        let mut vt = VtEmulator::new(TerminalSize::new(20, 4), 100);
        // A title, the cursor's position asked (DSR 6), the device's attributes asked (DA1), a bell.
        vt.feed(b"\x1b]2;hi\x07ab\x1b[6n\x1b[c\x07");
        let events = vt.take_events();
        assert_eq!(events.len(), 4, "NSH's own emulator answers both queries");
        assert_eq!(without_replies(events), vec![TerminalEmulatorEvent::Title("hi".into()), TerminalEmulatorEvent::Bell]);
    }

    #[test]
    fn the_sixteen_and_the_default_text_take_the_palettes_colours() {
        let dark = Palette::new(true);
        let red = recolour(style(Some(TerminalColor::Indexed(1)), Some(TerminalColor::Indexed(4)), false), &dark);
        assert_eq!(red.fg, Some(TerminalColor::Rgb(0xef, 0x6b, 0x6b)));
        assert_eq!(red.bg, Some(TerminalColor::Rgb(0x60, 0xa5, 0xfa)));
        let plain = recolour(TerminalStyle::default(), &dark);
        assert_eq!(plain.fg, Some(TerminalColor::Rgb(0xee, 0xf2, 0xf3)), "the palette's ink");
        assert_eq!(plain.bg, None, "the ground stays the view's");
        let light = recolour(style(Some(TerminalColor::Indexed(1)), None, false), &Palette::new(false));
        assert_eq!(light.fg, Some(TerminalColor::Rgb(0xc6, 0x28, 0x28)));
    }

    #[test]
    fn the_cube_the_greys_and_24_bit_colours_stay_as_asked() {
        let dark = Palette::new(true);
        let cube = recolour(style(Some(TerminalColor::Indexed(16)), Some(TerminalColor::Indexed(244)), false), &dark);
        assert_eq!((cube.fg, cube.bg), (Some(TerminalColor::Indexed(16)), Some(TerminalColor::Indexed(244))));
        let true_colour = recolour(style(Some(TerminalColor::Rgb(1, 2, 3)), None, false), &dark);
        assert_eq!(true_colour.fg, Some(TerminalColor::Rgb(1, 2, 3)));
    }

    #[test]
    fn an_inverse_cell_with_no_colours_swaps_the_palettes_ink_and_ground() {
        let light = Palette::new(false);
        let inverse = recolour(style(None, None, true), &light);
        assert_eq!(inverse.fg, Some(TerminalColor::Rgb(0x12, 0x1c, 0x20)));
        assert_eq!(inverse.bg, Some(TerminalColor::Rgb(0xff, 0xff, 0xff)));
        assert!(inverse.inverse, "Terminal swaps them");
    }

    #[test]
    fn palette_follows_interface_ink_and_pane_tokens() {
        let mut tokens = Tokens::default();
        tokens.set_color("ink", AdaptiveColor::rgb(0x3b2f2f, 0xd4e4ff));
        tokens.set_color("pane", AdaptiveColor::rgb(0xfdf6e3, 0x0a0c10));
        let light = palette_with_tokens(false, &tokens);
        assert_eq!(light.foreground, (0x3b, 0x2f, 0x2f));
        assert_eq!(light.background, (0xfd, 0xf6, 0xe3));
        assert_eq!(light.ansi(1), (0xc6, 0x28, 0x28), "light pane keeps light ANSI");

        let dark = palette_with_tokens(true, &tokens);
        assert_eq!(dark.foreground, (0xd4, 0xe4, 0xff));
        assert_eq!(dark.background, (0x0a, 0x0c, 0x10));
        assert_eq!(dark.ansi(1), (0xef, 0x6b, 0x6b), "dark pane keeps dark ANSI");
    }

    #[test]
    fn inverted_custom_pane_picks_matching_ansi_and_transparent_pane_falls_back() {
        let mut inverted = Tokens::default();
        inverted.set_color("ink", AdaptiveColor::rgb(0xc0caf5, 0x121c20));
        inverted.set_color("pane", AdaptiveColor::rgb(0x1a1b26, 0xfdf6e3));
        // Dark pane while the window is in light appearance: bright dark-mode ANSI stays readable.
        assert_eq!(palette_with_tokens(false, &inverted).ansi(1), (0xef, 0x6b, 0x6b));
        // Light pane while the window is in dark appearance: crisp light-mode ANSI stays readable.
        assert_eq!(palette_with_tokens(true, &inverted).ansi(1), (0xc6, 0x28, 0x28));

        let mut clear = Tokens::default();
        clear.set_color("pane", AdaptiveColor::TRANSPARENT);
        let fallback = palette_with_tokens(false, &clear);
        assert_eq!(fallback.background, (0xff, 0xff, 0xff), "transparent pane keeps readable inverse text");
        assert_eq!(fallback.ansi(1), (0xc6, 0x28, 0x28));
    }
}
