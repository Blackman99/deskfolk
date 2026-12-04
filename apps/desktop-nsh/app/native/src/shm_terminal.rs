//! Direct shared-memory terminal grid reader (`deskfolk-vt-shm`) for desktop NSH panes.
//!
//! When the local Bun daemon runs with `libdeskfolk_vt_shm`, it publishes each terminal's parsed
//! cell grid into a lock-free seqlock shared-memory file (`<dataDir>/vt-shm/<id>.shm`).
//! [`ShmTerminalReader`] maps that file read-only so `nsh_base::Terminal` renders straight from
//! the daemon's cells with zero duplicate VT parsing, zero second screen buffer, and zero terminal
//! byte traffic over localhost WebSocket.

use nsh_core::prelude::*;

#[cfg(not(target_arch = "wasm32"))]
mod desktop {
    use std::cell::RefCell;
    use std::collections::HashMap;

    use deskfolk_vt_shm::shm::{
        ATTR_BOLD, ATTR_DIM, ATTR_INVERSE, ATTR_ITALIC, ATTR_STRIKE, ATTR_UNDERLINE,
        ATTR_WIDE_CONT, FLAG_APP_CURSOR, FLAG_BRACKETED_PASTE, FLAG_CURSOR_HIDDEN, ShmCell,
        ShmReader, UnpackedColor, unpack_color,
    };
    use nsh_base::{
        TerminalColor, TerminalCursor, TerminalLine, TerminalModes, TerminalRun, TerminalStyle,
    };

    thread_local! {
        static POLL_READERS: RefCell<HashMap<String, ShmReader>> = RefCell::new(HashMap::new());
    }

    pub struct ShmTerminalReader {
        path: String,
        reader: ShmReader,
        row_buf: Vec<ShmCell>,
    }

    impl ShmTerminalReader {
        pub fn open(path: &str) -> Option<Self> {
            let reader = ShmReader::open(path).ok()?;
            Some(Self {
                path: path.to_owned(),
                reader,
                row_buf: Vec::with_capacity(256),
            })
        }

        pub fn path(&self) -> &str {
            &self.path
        }

        pub fn line_count(&mut self, fallback_rows: usize) -> usize {
            let hdr = self.reader.header_snapshot();
            (hdr.total_lines as usize)
                .max(hdr.rows as usize)
                .max(fallback_rows)
        }

        pub fn line(&mut self, index: usize) -> TerminalLine {
            if !self.reader.read_line(index, &mut self.row_buf) {
                return TerminalLine::default();
            }
            cells_to_line(&self.row_buf)
        }

        pub fn cursor(&mut self) -> Option<TerminalCursor> {
            let hdr = self.reader.header_snapshot();
            if hdr.flags & FLAG_CURSOR_HIDDEN != 0 {
                return None;
            }
            let mut cursor = TerminalCursor::default();
            cursor.col = hdr.cursor_col as u16;
            cursor.row = hdr.cursor_row as u16;
            Some(cursor)
        }

        pub fn cursor_position(&mut self) -> TerminalCursor {
            let hdr = self.reader.header_snapshot();
            let mut cursor = TerminalCursor::default();
            cursor.col = hdr.cursor_col as u16;
            cursor.row = hdr.cursor_row as u16;
            cursor
        }

        pub fn modes(&mut self) -> TerminalModes {
            let hdr = self.reader.header_snapshot();
            let mut modes = TerminalModes::default();
            modes.application_cursor = hdr.flags & FLAG_APP_CURSOR != 0;
            modes.bracketed_paste = hdr.flags & FLAG_BRACKETED_PASTE != 0;
            modes
        }
    }

    fn color_of(packed: u32) -> Option<TerminalColor> {
        match unpack_color(packed) {
            UnpackedColor::Default => None,
            UnpackedColor::Indexed(i) => Some(TerminalColor::Indexed(i)),
            UnpackedColor::Rgb(r, g, b) => Some(TerminalColor::Rgb(r, g, b)),
        }
    }

    fn style_of(cell: ShmCell) -> TerminalStyle {
        let mut s = TerminalStyle::default();
        s.fg = color_of(cell.fg);
        s.bg = color_of(cell.bg);
        s.bold = cell.attrs & ATTR_BOLD != 0;
        s.dim = cell.attrs & ATTR_DIM != 0;
        s.italic = cell.attrs & ATTR_ITALIC != 0;
        s.underline = cell.attrs & ATTR_UNDERLINE != 0;
        s.strikethrough = cell.attrs & ATTR_STRIKE != 0;
        s.inverse = cell.attrs & ATTR_INVERSE != 0;
        s
    }

    pub(crate) fn cells_to_line(cells: &[ShmCell]) -> TerminalLine {
        let mut runs: Vec<TerminalRun> = Vec::new();
        let mut kept = (0usize, 0usize);
        for &cell in cells {
            if cell.attrs & ATTR_WIDE_CONT != 0 {
                continue;
            }
            let ch = char::from_u32(cell.ch).unwrap_or(' ');
            let style = style_of(cell);
            let blank = ch == ' ' && style == TerminalStyle::default();
            match runs.last_mut() {
                Some(run) if run.style == style => run.text.push(ch),
                _ => runs.push(TerminalRun::new(ch.to_string(), style)),
            }
            if !blank {
                kept = (runs.len(), runs.last().map_or(0, |r| r.text.len()));
            }
        }
        runs.truncate(kept.0);
        if let Some(last) = runs.last_mut() {
            last.text.truncate(kept.1);
        }
        TerminalLine::new(runs)
    }

    pub fn poll(path: &str) -> Vec<f64> {
        POLL_READERS.with(|cell| {
            let mut map = cell.borrow_mut();
            let reader = match map.get_mut(path) {
                Some(r) => r,
                None => {
                    let Ok(opened) = ShmReader::open(path) else {
                        return Vec::new();
                    };
                    map.insert(path.to_owned(), opened);
                    map.get_mut(path).expect("just inserted")
                }
            };
            let hdr = reader.header_snapshot();
            vec![hdr.seq as f64, hdr.flags as f64]
        })
    }

    pub fn close(path: &str) {
        POLL_READERS.with(|cell| {
            cell.borrow_mut().remove(path);
        });
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) use desktop::ShmTerminalReader;

/// Lock-free shared-memory terminal observer exposed to TSX (`deskfolk/native`).
#[module]
pub struct ShmTerminal;

#[module]
impl ShmTerminal {
    /// Whether this target supports direct shared-memory terminal rendering (desktop hosts only).
    pub fn supported() -> bool {
        cfg!(not(target_arch = "wasm32"))
    }

    /// Reads `[generation, flags]` atomically from the daemon's shared-memory terminal header.
    /// Returns an empty array if the file cannot be mapped.
    pub fn poll(path: String) -> Vec<f64> {
        #[cfg(not(target_arch = "wasm32"))]
        {
            desktop::poll(&path)
        }
        #[cfg(target_arch = "wasm32")]
        {
            let _ = path;
            Vec::new()
        }
    }

    /// Releases the cached shared-memory reader for `path` when a terminal pane unmounts.
    pub fn close(path: String) {
        #[cfg(not(target_arch = "wasm32"))]
        {
            desktop::close(&path);
        }
        #[cfg(target_arch = "wasm32")]
        {
            let _ = path;
        }
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use std::time::{SystemTime, UNIX_EPOCH};

    use deskfolk_vt_shm::emulator::VtEngine;
    use nsh_base::TerminalColor;

    use super::ShmTerminalReader;

    #[test]
    fn reads_lines_colors_wide_chars_cursor_and_modes_from_daemon_shm() {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let path = std::env::temp_dir().join(format!("deskfolk-nsh-shm-{nanos}.shm"));

        let mut engine = VtEngine::new(4, 20, 100, Some(path.clone()));
        engine.feed(
            "\x1b[31m中文\x1b[0m ok\x1b[?1h\x1b[?2004h".as_bytes(),
            false,
            24,
        );

        let mut reader = ShmTerminalReader::open(path.to_str().unwrap()).expect("open shm");
        assert_eq!(reader.line_count(4), 4);
        let line = reader.line(0);
        assert_eq!(line.text(), "中文 ok");
        assert_eq!(line.runs[0].style.fg, Some(TerminalColor::Indexed(1)));
        assert_eq!(line.runs[1].style.fg, None);
        let cursor = reader.cursor().expect("visible cursor");
        assert_eq!((cursor.row, cursor.col), (0, 7));
        let modes = reader.modes();
        assert!(modes.application_cursor && modes.bracketed_paste);

        // Poll API observes monotonic sequence bump.
        let p1 = super::desktop::poll(path.to_str().unwrap());
        engine.feed(b"\r\nnext", false, 30);
        let p2 = super::desktop::poll(path.to_str().unwrap());
        assert!(p2[0] > p1[0]);
        assert_eq!(reader.line(1).text(), "next");
        super::desktop::close(path.to_str().unwrap());

        drop(engine);
        assert!(!path.exists());
    }
}
