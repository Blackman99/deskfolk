//! A Mac's screens, one at a time. macOS Screen Sharing sends every screen of a Mac in one
//! framebuffer, the screens side by side as they are arranged; with three screens a phone shows
//! each at a sliver of its width. The Mac reports its screens when the client lists two of Apple's
//! pseudo-encodings (`APPLE_DISPLAY_INFO` and `APPLE_DISPLAY_LAYOUT`), as a one-rectangle update,
//! and takes `SetDisplay` to send one screen (or all of them again): the framebuffer becomes that
//! screen's own pixels.
//!
//! Measured on macOS 27 from a client that speaks plain RFB 3.8, as this one does:
//! - the layout arrives unasked once the encodings are listed, and again at every change;
//! - `SetDisplay` narrows the framebuffer, and the new size comes only in the layout, never as a
//!   DesktopSize rectangle;
//! - a layout drops the update requests the Mac was holding, so nothing more arrives until the
//!   client asks again, and then it must ask for the whole screen;
//! - a request sent right behind SetDisplay is not dropped: the Mac answers it after the switch,
//!   and a second whole screen follows the one asked for after the answering layout (2.4 frames,
//!   6.2 MB, where one 5K frame is 2.6 MB). So while an ask is out the client asks for nothing;
//!   the answering layout comes unasked, and the whole screen is asked for once after it. Should
//!   none come, the page asks for the whole screen itself after a few seconds (`asking`).
//!
//! The formats follow remotex's measured notes (`docs/apple-vnc-889.md`, github.com/andrewtheguy/remotex,
//! MIT); the code is this client's own.
//!
//! The page asks for one screen by default, the main one, or the one it was showing last.

use serde_json::{Value, json};

use super::protocol::*;
use super::session::{Failure, Session};

/// The layout's header after its `u16` length, and each screen's record.
const HEAD: usize = 0x14;
const RECORD: usize = 0x38;
/// Apple's own viewer takes at most this many screens.
const MOST: usize = 25;

/// One screen, where it is in the Mac's arrangement, in points (as System Settings shows it).
#[derive(Debug, Clone, PartialEq)]
pub struct Display {
    pub id: u32,
    pub main: bool,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    /// Server-side scaling factor reported by macOS Screen Sharing (`+0x08`, 1.0 = native).
    pub scale: f64,
    /// Unscaled pixel dimensions reported in the record's pixel bounds (`+0x1c..+0x24`).
    pub pixel_width: u32,
    pub pixel_height: u32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Layout {
    /// The screen being sent; `None`: all of them.
    pub current: Option<u32>,
    /// The framebuffer's size in pixels, which follows the choice and server scaling.
    pub width: usize,
    pub height: usize,
    pub displays: Vec<Display>,
}

/// Which screen the page wants.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Want {
    All,
    Main,
    Id(u32),
}

/// The layout's payload (after its `u16` length): the header, then a record per screen. Members of
/// a mirror set share an origin; only the first is kept, the rest are the same picture.
pub fn parse_layout(p: &[u8]) -> Result<Layout, String> {
    if p.len() < HEAD {
        return Err("The Mac's display layout is too short".into());
    }
    let count = be16(p, 0x12);
    if count == 0 || count > MOST || p.len() < HEAD + count * RECORD {
        return Err(format!("The Mac's display layout lists {count} displays in {} bytes", p.len()));
    }
    let current = match be32(p, 0x0a) {
        u32::MAX => None,
        id => Some(id),
    };
    let mut displays: Vec<Display> = Vec::new();
    for record in p[HEAD..HEAD + count * RECORD].chunks_exact(RECORD) {
        let signed = |at: usize| i32::from(i16::from_be_bytes([record[at], record[at + 1]]));
        let raw_scale = f64::from_be_bytes(record[0x08..0x10].try_into().expect("8 bytes"));
        let scale = if raw_scale.is_finite() && raw_scale > 0.0 && raw_scale <= 1.0 { raw_scale } else { 1.0 };
        // Edges, top, left, bottom, right (points at +0x14, unscaled pixels at +0x1c).
        let (top, left, bottom, right) = (signed(0x14), signed(0x16), signed(0x18), signed(0x1a));
        let (ptop, pleft, pbottom, pright) = (signed(0x1c), signed(0x1e), signed(0x20), signed(0x22));
        let flags = be32(record, 0x24);
        let mirrored = flags & 0b10 != 0;
        if right <= left || bottom <= top || (mirrored && displays.iter().any(|d| (d.x, d.y) == (left, top))) {
            continue;
        }
        let width = (right - left) as u32;
        let height = (bottom - top) as u32;
        let pixel_width = if pright > pleft { (pright - pleft) as u32 } else { width };
        let pixel_height = if pbottom > ptop { (pbottom - ptop) as u32 } else { height };
        displays.push(Display {
            id: be32(record, 0x10),
            main: flags & 1 != 0,
            x: left,
            y: top,
            width,
            height,
            scale,
            pixel_width,
            pixel_height,
        });
    }
    if displays.is_empty() {
        return Err("The Mac's display layout has no usable display".into());
    }
    Ok(Layout { current, width: be16(p, 6), height: be16(p, 8), displays })
}

impl Layout {
    /// The view to ask for: `None` is all the screens. With one screen there is nothing to choose,
    /// and the view stays as the Mac has it.
    pub fn target(&self, want: Want) -> Option<u32> {
        if self.displays.len() < 2 {
            return self.current;
        }
        let main = self.displays.iter().find(|d| d.main).unwrap_or(&self.displays[0]).id;
        match want {
            Want::All => None,
            Want::Main => Some(main),
            Want::Id(id) => Some(if self.displays.iter().any(|d| d.id == id) { id } else { main }),
        }
    }

    /// The scale currently active on the Mac's framebuffer (`1.0` when unscaled).
    pub fn current_scale(&self) -> f64 {
        if let Some(id) = self.current {
            if let Some(d) = self.displays.iter().find(|d| d.id == id) {
                return d.scale;
            }
        }
        self.displays.first().map(|d| d.scale).unwrap_or(1.0)
    }

    /// The unscaled pixel dimensions of the view being sent (what macOS expects for pointer
    /// coordinates and what the UI uses as its stable `frame` size across server scaling changes).
    pub fn unscaled_size(&self) -> (usize, usize) {
        let scale = self.current_scale();
        if (scale - 1.0).abs() <= 0.005 {
            return (self.width, self.height);
        }
        if let Some(id) = self.current {
            if let Some(d) = self.displays.iter().find(|d| d.id == id) {
                if d.pixel_width > 0 && d.pixel_height > 0 {
                    return (d.pixel_width as usize, d.pixel_height as usize);
                }
            }
        }
        (((self.width as f64) / scale).round().max(1.0) as usize, ((self.height as f64) / scale).round().max(1.0) as usize)
    }

    /// `asking`: a SetDisplay or SetServerScaling went out with this layout, and the picture waits
    /// for the answer.
    pub fn event(&self, asking: bool) -> Value {
        let displays: Vec<Value> = self
            .displays
            .iter()
            .map(|d| json!({"id": d.id, "main": d.main, "x": d.x, "y": d.y, "width": d.width, "height": d.height}))
            .collect();
        json!({"type": "displays", "current": self.current, "displays": displays, "asking": asking, "scale": self.current_scale()})
    }
}

impl Session {
    /// A layout from the Mac: take its framebuffer, say what it has, and ask sequentially for
    /// the screen (`SetDisplay`) and then the server scaling (`0x08`) when needed.
    pub(super) fn on_layout(&mut self, payload: &[u8]) -> Result<(), Failure> {
        // The Mac dropped both pending update requests and auto-updates either way: ask for the
        // whole screen and re-enable auto-updates once the target view is in place.
        self.awaiting_layout = false;
        self.repaint = true;
        self.auto_updates = false;
        let layout = match parse_layout(payload) {
            Ok(layout) => layout,
            // One this client can't read is passed over rather than ending a session that showed
            // the screen before displays were asked for.
            Err(_) => return Ok(()),
        };
        // The Mac draws its next rectangles on this framebuffer, whichever view comes next.
        if layout.width > 0 && layout.height > 0 {
            let (dw, dh) = layout.unscaled_size();
            self.resize_surface(layout.width, layout.height, dw, dh)?;
        }
        let target = layout.target(self.want);
        let asking = if target != layout.current && self.display_asked != Some(target) {
            self.scale_asked = None;
            self.ask_display(target);
            true
        } else {
            self.display_asked = None;
            if let Some(want_scale) = self.want_scale {
                let current_scale = layout.current_scale();
                let already_asked = self.scale_asked.is_some_and(|asked| (asked - want_scale).abs() <= 0.005);
                if (want_scale - current_scale).abs() > 0.02 && !already_asked {
                    self.ask_scale(want_scale);
                    true
                } else {
                    self.scale_asked = None;
                    false
                }
            } else {
                self.scale_asked = None;
                false
            }
        };
        self.emit(layout.event(asking));
        self.layout = Some(layout);
        Ok(())
    }

    fn ask_display(&mut self, target: Option<u32>) {
        self.out.extend(set_display(target));
        self.display_asked = Some(target);
        self.auto_updates = false;
    }

    fn ask_scale(&mut self, scale: f64) {
        self.out.extend(set_server_scaling(scale));
        self.scale_asked = Some(scale);
        self.auto_updates = false;
    }

    /// The page's choice. Before the Mac's first layout it is only kept; after it, the Mac is asked
    /// at once and its answering layout brings the new picture. Whether it asked.
    pub fn select_display(&mut self, want: Want) -> bool {
        self.want = want;
        self.display_asked = None;
        self.scale_asked = None;
        if !self.connected() {
            return false;
        }
        let Some(layout) = &self.layout else { return false };
        let target = layout.target(want);
        if target == layout.current {
            return false;
        }
        self.ask_display(target);
        true
    }

    /// Desired server-side scale (`(0, 1]`) for macOS Screen Sharing. Stored before the first
    /// layout; once connected and settled on a display, sends `SetServerScaling` (`0x08`) if it
    /// differs from the active scale. Returns whether a request was sent.
    pub fn set_scale(&mut self, scale: f64) -> bool {
        if !scale.is_finite() {
            return false;
        }
        let clamped = scale.clamp(0.25, 1.0);
        self.want_scale = Some(clamped);
        if !self.connected() || !self.apple || self.display_asked.is_some() || self.video_paused {
            return false;
        }
        let Some(layout) = &self.layout else { return false };
        if (clamped - layout.current_scale()).abs() <= 0.02 {
            self.scale_asked = None;
            return false;
        }
        self.ask_scale(clamped);
        true
    }
}
