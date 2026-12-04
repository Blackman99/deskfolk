//! Native VT100/ANSI terminal emulator powered by `vte` with query replies, ANSI serialization,
//! and lock-free shared-memory grid publishing ([`ShmWriter`]).

use std::collections::VecDeque;
use std::fmt::Write as _;
use std::path::PathBuf;

use unicode_width::UnicodeWidthChar;
use vte::{Params, Parser, Perform};

use crate::shm::{
    ATTR_BOLD, ATTR_DIM, ATTR_INVERSE, ATTR_ITALIC, ATTR_STRIKE, ATTR_UNDERLINE, ATTR_WIDE,
    ATTR_WIDE_CONT, COLOR_DEFAULT, FLAG_ALTERNATE, FLAG_APP_CURSOR, FLAG_BRACKETED_PASTE,
    FLAG_CURSOR_HIDDEN, ShmCell, ShmWriter, UnpackedColor, pack_indexed, pack_rgb, unpack_color,
};

#[derive(Clone, Default, Debug)]
pub struct ScreenColors {
    pub foreground: Option<String>,
    pub background: Option<String>,
    pub cursor: Option<String>,
    pub palette: Vec<Option<String>>,
}

#[derive(Clone, Copy, Default)]
struct Pen {
    fg: u32,
    bg: u32,
    attrs: u16,
}

#[derive(Clone, Copy, Default)]
struct SavedCursor {
    row: usize,
    col: usize,
    pen: Pen,
}

struct ScreenBuffer {
    rows: usize,
    cols: usize,
    scrollback_cap: usize,
    scrollback: VecDeque<Vec<ShmCell>>,
    grid: Vec<Vec<ShmCell>>,
    cursor_row: usize,
    cursor_col: usize,
    wrap_next: bool,
    scroll_top: usize,
    scroll_bottom: usize,
    saved: SavedCursor,
}

impl ScreenBuffer {
    fn new(rows: usize, cols: usize, scrollback_cap: usize) -> Self {
        let rows = rows.max(1);
        let cols = cols.max(1);
        Self {
            rows,
            cols,
            scrollback_cap,
            scrollback: VecDeque::new(),
            grid: vec![vec![ShmCell::BLANK; cols]; rows],
            cursor_row: 0,
            cursor_col: 0,
            wrap_next: false,
            scroll_top: 0,
            scroll_bottom: rows - 1,
            saved: SavedCursor::default(),
        }
    }

    fn resize(&mut self, rows: usize, cols: usize) {
        let rows = rows.max(1);
        let cols = cols.max(1);
        for line in &mut self.grid {
            line.resize(cols, ShmCell::BLANK);
        }
        while self.grid.len() < rows {
            self.grid.push(vec![ShmCell::BLANK; cols]);
        }
        while self.grid.len() > rows {
            if self.cursor_row < self.grid.len() - 1 {
                self.grid.pop();
            } else {
                let top = self.grid.remove(0);
                self.push_scrollback(top);
                self.cursor_row = self.cursor_row.saturating_sub(1);
            }
        }
        self.rows = rows;
        self.cols = cols;
        self.cursor_row = self.cursor_row.min(rows - 1);
        self.cursor_col = self.cursor_col.min(cols - 1);
        self.scroll_top = 0;
        self.scroll_bottom = rows - 1;
        self.wrap_next = false;
    }

    fn push_scrollback(&mut self, line: Vec<ShmCell>) {
        if self.scrollback_cap == 0 {
            return;
        }
        if self.scrollback.len() >= self.scrollback_cap {
            self.scrollback.pop_front();
        }
        self.scrollback.push_back(line);
    }

    fn scroll_up(&mut self, count: usize, save_history: bool) {
        let top = self.scroll_top.min(self.rows - 1);
        let bottom = self.scroll_bottom.min(self.rows - 1);
        if top > bottom {
            return;
        }
        let region_len = bottom - top + 1;
        let n = count.min(region_len);
        for _ in 0..n {
            let removed = self.grid.remove(top);
            if save_history && top == 0 && bottom == self.rows - 1 {
                self.push_scrollback(removed);
            }
            self.grid.insert(bottom, vec![ShmCell::BLANK; self.cols]);
        }
    }

    fn scroll_down(&mut self, count: usize) {
        let top = self.scroll_top.min(self.rows - 1);
        let bottom = self.scroll_bottom.min(self.rows - 1);
        if top > bottom {
            return;
        }
        let region_len = bottom - top + 1;
        let n = count.min(region_len);
        for _ in 0..n {
            self.grid.remove(bottom);
            self.grid.insert(top, vec![ShmCell::BLANK; self.cols]);
        }
    }

    fn line_feed(&mut self, save_history: bool) {
        self.wrap_next = false;
        if self.cursor_row == self.scroll_bottom {
            self.scroll_up(1, save_history);
        } else if self.cursor_row + 1 < self.rows {
            self.cursor_row += 1;
        }
    }

    fn reverse_index(&mut self) {
        self.wrap_next = false;
        if self.cursor_row == self.scroll_top {
            self.scroll_down(1);
        } else if self.cursor_row > 0 {
            self.cursor_row -= 1;
        }
    }

    fn clear_keeping_cursor_line(&mut self) {
        let kept = self
            .grid
            .get(self.cursor_row)
            .cloned()
            .unwrap_or_else(|| vec![ShmCell::BLANK; self.cols]);
        self.scrollback.clear();
        self.grid = vec![vec![ShmCell::BLANK; self.cols]; self.rows];
        self.grid[0] = kept;
        self.cursor_row = 0;
        self.wrap_next = false;
        self.scroll_top = 0;
        self.scroll_bottom = self.rows - 1;
    }

    fn clear_all(&mut self) {
        self.grid = vec![vec![ShmCell::BLANK; self.cols]; self.rows];
        self.cursor_row = 0;
        self.cursor_col = 0;
        self.wrap_next = false;
    }
}

struct State {
    normal: ScreenBuffer,
    alternate: ScreenBuffer,
    in_alternate: bool,
    pen: Pen,
    cursor_hidden: bool,
    cursor_shape: u32,
    app_cursor: bool,
    bracketed_paste: bool,
    mouse_mode: u16,
    mouse_encoding: u16,
    colors: ScreenColors,
    quiet: bool,
    replies: Vec<String>,
    stream_offset: u64,
}

impl State {
    fn active(&self) -> &ScreenBuffer {
        if self.in_alternate { &self.alternate } else { &self.normal }
    }

    fn active_mut(&mut self) -> &mut ScreenBuffer {
        if self.in_alternate { &mut self.alternate } else { &mut self.normal }
    }

    fn push_reply(&mut self, s: &str) {
        if !self.quiet {
            self.replies.push(s.to_owned());
        }
    }

    fn put_char(&mut self, ch: char) {
        let w = char_width(ch);
        if w == 0 {
            return;
        }
        let save_history = !self.in_alternate;
        let pen = self.pen;
        let buf = self.active_mut();
        if buf.wrap_next {
            buf.wrap_next = false;
            buf.cursor_col = 0;
            buf.line_feed(save_history);
        }
        if w == 2 && buf.cursor_col + 1 >= buf.cols && buf.cols >= 2 {
            buf.grid[buf.cursor_row][buf.cursor_col] = ShmCell::BLANK;
            buf.cursor_col = 0;
            buf.line_feed(save_history);
        }
        let row = buf.cursor_row;
        let col = buf.cursor_col;
        let mut attrs = pen.attrs;
        if w == 2 {
            attrs |= ATTR_WIDE;
        }
        buf.grid[row][col] = ShmCell {
            ch: ch as u32,
            fg: pen.fg,
            bg: pen.bg,
            attrs,
            pad: 0,
        };
        if w == 2 && col + 1 < buf.cols {
            buf.grid[row][col + 1] = ShmCell {
                ch: 0,
                fg: pen.fg,
                bg: pen.bg,
                attrs: pen.attrs | ATTR_WIDE_CONT,
                pad: 0,
            };
        }
        let next_col = col + w;
        if next_col >= buf.cols {
            buf.cursor_col = buf.cols - 1;
            buf.wrap_next = true;
        } else {
            buf.cursor_col = next_col;
        }
    }

    fn set_private_mode(&mut self, mode: u16, enable: bool) {
        match mode {
            1 => self.app_cursor = enable,
            25 => self.cursor_hidden = !enable,
            47 | 1047 => {
                if enable && !self.in_alternate {
                    self.alternate.clear_all();
                    self.in_alternate = true;
                } else if !enable && self.in_alternate {
                    self.in_alternate = false;
                }
            }
            1049 => {
                if enable && !self.in_alternate {
                    self.normal.saved = SavedCursor {
                        row: self.normal.cursor_row,
                        col: self.normal.cursor_col,
                        pen: self.pen,
                    };
                    self.alternate.clear_all();
                    self.alternate.scroll_top = 0;
                    self.alternate.scroll_bottom = self.alternate.rows - 1;
                    self.in_alternate = true;
                } else if !enable && self.in_alternate {
                    self.in_alternate = false;
                    self.normal.cursor_row = self.normal.saved.row.min(self.normal.rows - 1);
                    self.normal.cursor_col = self.normal.saved.col.min(self.normal.cols - 1);
                    self.normal.wrap_next = false;
                    self.pen = self.normal.saved.pen;
                }
            }
            1000 | 1002 | 1003 => {
                if enable {
                    self.mouse_mode = mode;
                } else if self.mouse_mode == mode {
                    self.mouse_mode = 0;
                }
            }
            1005 | 1006 | 1015 | 1016 => {
                if enable {
                    self.mouse_encoding = mode;
                } else if self.mouse_encoding == mode {
                    self.mouse_encoding = 0;
                }
            }
            2004 => self.bracketed_paste = enable,
            _ => {}
        }
    }

    fn apply_sgr(&mut self, params: &Params) {
        let mut iter = params.iter();
        let mut any = false;
        while let Some(sub) = iter.next() {
            any = true;
            let code = sub.first().copied().unwrap_or(0);
            match code {
                0 => self.pen = Pen::default(),
                1 => self.pen.attrs |= ATTR_BOLD,
                2 => self.pen.attrs |= ATTR_DIM,
                3 => self.pen.attrs |= ATTR_ITALIC,
                4 => self.pen.attrs |= ATTR_UNDERLINE,
                7 => self.pen.attrs |= ATTR_INVERSE,
                9 => self.pen.attrs |= ATTR_STRIKE,
                22 => self.pen.attrs &= !(ATTR_BOLD | ATTR_DIM),
                23 => self.pen.attrs &= !ATTR_ITALIC,
                24 => self.pen.attrs &= !ATTR_UNDERLINE,
                27 => self.pen.attrs &= !ATTR_INVERSE,
                29 => self.pen.attrs &= !ATTR_STRIKE,
                30..=37 => self.pen.fg = pack_indexed((code - 30) as u8),
                39 => self.pen.fg = COLOR_DEFAULT,
                40..=47 => self.pen.bg = pack_indexed((code - 40) as u8),
                49 => self.pen.bg = COLOR_DEFAULT,
                90..=97 => self.pen.fg = pack_indexed((code - 90 + 8) as u8),
                100..=107 => self.pen.bg = pack_indexed((code - 100 + 8) as u8),
                38 | 48 => {
                    let is_fg = code == 38;
                    let color = if sub.len() >= 3 && sub[1] == 5 {
                        Some(pack_indexed(sub[2].min(255) as u8))
                    } else if sub.len() >= 5 && sub[1] == 2 {
                        let off = if sub.len() >= 6 { 3 } else { 2 };
                        Some(pack_rgb(
                            sub[off].min(255) as u8,
                            sub[off + 1].min(255) as u8,
                            sub[off + 2].min(255) as u8,
                        ))
                    } else {
                        match iter.next().and_then(|p| p.first().copied()) {
                            Some(5) => iter
                                .next()
                                .and_then(|p| p.first().copied())
                                .map(|idx| pack_indexed(idx.min(255) as u8)),
                            Some(2) => {
                                let r = iter.next().and_then(|p| p.first().copied()).unwrap_or(0);
                                let g = iter.next().and_then(|p| p.first().copied()).unwrap_or(0);
                                let b = iter.next().and_then(|p| p.first().copied()).unwrap_or(0);
                                Some(pack_rgb(r.min(255) as u8, g.min(255) as u8, b.min(255) as u8))
                            }
                            _ => None,
                        }
                    };
                    if let Some(c) = color {
                        if is_fg {
                            self.pen.fg = c;
                        } else {
                            self.pen.bg = c;
                        }
                    }
                }
                _ => {}
            }
        }
        if !any {
            self.pen = Pen::default();
        }
    }

    fn answer_osc_dynamic(&mut self, ident: u16, parts: &[&[u8]]) {
        let mut out = Vec::new();
        for (idx, part) in parts.iter().enumerate() {
            if *part != b"?" {
                continue;
            }
            let which = ident + idx as u16;
            let colour = match which {
                10 => self.colors.foreground.as_deref(),
                11 => self.colors.background.as_deref(),
                12 => self.colors.cursor.as_deref().or(self.colors.foreground.as_deref()),
                _ => None,
            };
            if let Some(hex) = colour {
                out.push(format!("\x1b]{which};{}\x1b\\", x_rgb(hex)));
            }
        }
        for reply in out {
            self.push_reply(&reply);
        }
    }

    fn answer_osc_palette(&mut self, parts: &[&[u8]]) {
        let mut out = Vec::new();
        let mut i = 0;
        while i + 1 < parts.len() {
            if parts[i + 1] == b"?" {
                if let Ok(text) = std::str::from_utf8(parts[i]) {
                    if let Ok(index) = text.parse::<usize>() {
                        if let Some(Some(hex)) = self.colors.palette.get(index) {
                            out.push(format!("\x1b]4;{index};{}\x1b\\", x_rgb(hex)));
                        }
                    }
                }
            }
            i += 2;
        }
        for reply in out {
            self.push_reply(&reply);
        }
    }
}

impl Perform for State {
    fn print(&mut self, c: char) {
        self.put_char(c);
    }

    fn execute(&mut self, byte: u8) {
        let save_history = !self.in_alternate;
        let buf = self.active_mut();
        match byte {
            b'\r' => {
                buf.cursor_col = 0;
                buf.wrap_next = false;
            }
            b'\n' | 0x0b | 0x0c => buf.line_feed(save_history),
            0x08 => {
                buf.wrap_next = false;
                buf.cursor_col = buf.cursor_col.saturating_sub(1);
            }
            b'\t' => {
                buf.wrap_next = false;
                let next = ((buf.cursor_col / 8) + 1) * 8;
                buf.cursor_col = next.min(buf.cols - 1);
            }
            _ => {}
        }
    }

    fn osc_dispatch(&mut self, params: &[&[u8]], _bell_terminated: bool) {
        if params.len() < 2 {
            return;
        }
        let Ok(cmd) = std::str::from_utf8(params[0]) else { return };
        match cmd {
            "10" => self.answer_osc_dynamic(10, &params[1..]),
            "11" => self.answer_osc_dynamic(11, &params[1..]),
            "12" => self.answer_osc_dynamic(12, &params[1..]),
            "4" => self.answer_osc_palette(&params[1..]),
            _ => {}
        }
    }

    fn esc_dispatch(&mut self, intermediates: &[u8], _ignore: bool, byte: u8) {
        if !intermediates.is_empty() {
            return;
        }
        match byte {
            b'7' => {
                let pen = self.pen;
                let buf = self.active_mut();
                buf.saved = SavedCursor {
                    row: buf.cursor_row,
                    col: buf.cursor_col,
                    pen,
                };
            }
            b'8' => {
                let saved = self.active().saved;
                let buf = self.active_mut();
                buf.cursor_row = saved.row.min(buf.rows - 1);
                buf.cursor_col = saved.col.min(buf.cols - 1);
                buf.wrap_next = false;
                self.pen = saved.pen;
            }
            b'D' => {
                let save = !self.in_alternate;
                self.active_mut().line_feed(save);
            }
            b'E' => {
                let save = !self.in_alternate;
                let buf = self.active_mut();
                buf.cursor_col = 0;
                buf.line_feed(save);
            }
            b'M' => self.active_mut().reverse_index(),
            b'c' => {
                let rows = self.normal.rows;
                let cols = self.normal.cols;
                let sb = self.normal.scrollback_cap;
                self.normal = ScreenBuffer::new(rows, cols, sb);
                self.alternate = ScreenBuffer::new(rows, cols, 0);
                self.in_alternate = false;
                self.pen = Pen::default();
                self.cursor_hidden = false;
                self.cursor_shape = 0;
                self.app_cursor = false;
                self.bracketed_paste = false;
                self.mouse_mode = 0;
                self.mouse_encoding = 0;
            }
            _ => {}
        }
    }

    fn csi_dispatch(&mut self, params: &Params, intermediates: &[u8], _ignore: bool, action: char) {
        let p = |idx: usize, default: usize| -> usize {
            params
                .iter()
                .nth(idx)
                .and_then(|s| s.first().copied())
                .map(|v| if v == 0 { default } else { v as usize })
                .unwrap_or(default)
        };
        let p_zero = |idx: usize| -> usize {
            params
                .iter()
                .nth(idx)
                .and_then(|s| s.first().copied())
                .unwrap_or(0) as usize
        };

        // Private modes (`?`), soft reset (`!p`), and DECSCUSR (` q`).
        if intermediates == b"?" {
            match action {
                'h' | 'l' => {
                    let enable = action == 'h';
                    for sub in params.iter() {
                        if let Some(&mode) = sub.first() {
                            self.set_private_mode(mode, enable);
                        }
                    }
                }
                _ => {}
            }
            return;
        }
        if intermediates == b" " && action == 'q' {
            self.cursor_shape = p_zero(0) as u32;
            return;
        }
        if intermediates == b"!" && action == 'p' {
            // DECSTR soft reset
            self.pen = Pen::default();
            self.cursor_hidden = false;
            let buf = self.active_mut();
            buf.scroll_top = 0;
            buf.scroll_bottom = buf.rows - 1;
            buf.wrap_next = false;
            return;
        }
        if !intermediates.is_empty() {
            return;
        }

        match action {
            'm' => self.apply_sgr(params),
            'H' | 'f' => {
                let row = p(0, 1).saturating_sub(1);
                let col = p(1, 1).saturating_sub(1);
                let buf = self.active_mut();
                buf.cursor_row = row.min(buf.rows - 1);
                buf.cursor_col = col.min(buf.cols - 1);
                buf.wrap_next = false;
            }
            'A' => {
                let n = p(0, 1);
                let buf = self.active_mut();
                buf.cursor_row = buf.cursor_row.saturating_sub(n);
                buf.wrap_next = false;
            }
            'B' => {
                let n = p(0, 1);
                let buf = self.active_mut();
                buf.cursor_row = (buf.cursor_row + n).min(buf.rows - 1);
                buf.wrap_next = false;
            }
            'C' => {
                let n = p(0, 1);
                let buf = self.active_mut();
                buf.cursor_col = (buf.cursor_col + n).min(buf.cols - 1);
                buf.wrap_next = false;
            }
            'D' => {
                let n = p(0, 1);
                let buf = self.active_mut();
                buf.cursor_col = buf.cursor_col.saturating_sub(n);
                buf.wrap_next = false;
            }
            'E' => {
                let n = p(0, 1);
                let buf = self.active_mut();
                buf.cursor_row = (buf.cursor_row + n).min(buf.rows - 1);
                buf.cursor_col = 0;
                buf.wrap_next = false;
            }
            'F' => {
                let n = p(0, 1);
                let buf = self.active_mut();
                buf.cursor_row = buf.cursor_row.saturating_sub(n);
                buf.cursor_col = 0;
                buf.wrap_next = false;
            }
            'G' | '`' => {
                let col = p(0, 1).saturating_sub(1);
                let buf = self.active_mut();
                buf.cursor_col = col.min(buf.cols - 1);
                buf.wrap_next = false;
            }
            'd' => {
                let row = p(0, 1).saturating_sub(1);
                let buf = self.active_mut();
                buf.cursor_row = row.min(buf.rows - 1);
                buf.wrap_next = false;
            }
            'J' => {
                let mode = p_zero(0);
                let bg = self.pen.bg;
                let blank = ShmCell { bg, ..ShmCell::BLANK };
                let buf = self.active_mut();
                match mode {
                    0 => {
                        for c in buf.cursor_col..buf.cols {
                            buf.grid[buf.cursor_row][c] = blank;
                        }
                        for r in (buf.cursor_row + 1)..buf.rows {
                            buf.grid[r].fill(blank);
                        }
                    }
                    1 => {
                        for r in 0..buf.cursor_row {
                            buf.grid[r].fill(blank);
                        }
                        for c in 0..=buf.cursor_col.min(buf.cols - 1) {
                            buf.grid[buf.cursor_row][c] = blank;
                        }
                    }
                    2 => {
                        for r in 0..buf.rows {
                            buf.grid[r].fill(blank);
                        }
                    }
                    3 => buf.scrollback.clear(),
                    _ => {}
                }
            }
            'K' => {
                let mode = p_zero(0);
                let bg = self.pen.bg;
                let blank = ShmCell { bg, ..ShmCell::BLANK };
                let buf = self.active_mut();
                let r = buf.cursor_row;
                match mode {
                    0 => {
                        for c in buf.cursor_col..buf.cols {
                            buf.grid[r][c] = blank;
                        }
                    }
                    1 => {
                        for c in 0..=buf.cursor_col.min(buf.cols - 1) {
                            buf.grid[r][c] = blank;
                        }
                    }
                    2 => buf.grid[r].fill(blank),
                    _ => {}
                }
            }
            'X' => {
                let n = p(0, 1);
                let bg = self.pen.bg;
                let blank = ShmCell { bg, ..ShmCell::BLANK };
                let buf = self.active_mut();
                let r = buf.cursor_row;
                let end = (buf.cursor_col + n).min(buf.cols);
                for c in buf.cursor_col..end {
                    buf.grid[r][c] = blank;
                }
            }
            'P' => {
                let n = p(0, 1);
                let buf = self.active_mut();
                let r = buf.cursor_row;
                let c = buf.cursor_col;
                let count = n.min(buf.cols.saturating_sub(c));
                buf.grid[r].drain(c..(c + count));
                buf.grid[r].resize(buf.cols, ShmCell::BLANK);
            }
            '@' => {
                let n = p(0, 1);
                let buf = self.active_mut();
                let r = buf.cursor_row;
                let c = buf.cursor_col;
                let count = n.min(buf.cols.saturating_sub(c));
                for _ in 0..count {
                    buf.grid[r].insert(c, ShmCell::BLANK);
                }
                buf.grid[r].truncate(buf.cols);
            }
            'L' => {
                let n = p(0, 1);
                let buf = self.active_mut();
                if buf.cursor_row >= buf.scroll_top && buf.cursor_row <= buf.scroll_bottom {
                    let count = n.min(buf.scroll_bottom - buf.cursor_row + 1);
                    for _ in 0..count {
                        buf.grid.remove(buf.scroll_bottom);
                        buf.grid.insert(buf.cursor_row, vec![ShmCell::BLANK; buf.cols]);
                    }
                }
            }
            'M' => {
                let n = p(0, 1);
                let buf = self.active_mut();
                if buf.cursor_row >= buf.scroll_top && buf.cursor_row <= buf.scroll_bottom {
                    let count = n.min(buf.scroll_bottom - buf.cursor_row + 1);
                    for _ in 0..count {
                        buf.grid.remove(buf.cursor_row);
                        buf.grid.insert(buf.scroll_bottom, vec![ShmCell::BLANK; buf.cols]);
                    }
                }
            }
            'S' => {
                let n = p(0, 1);
                let save = !self.in_alternate;
                self.active_mut().scroll_up(n, save);
            }
            'T' => {
                let n = p(0, 1);
                self.active_mut().scroll_down(n);
            }
            'r' => {
                let buf = self.active_mut();
                let top = p(0, 1).saturating_sub(1);
                let bottom = p(1, buf.rows).saturating_sub(1).min(buf.rows - 1);
                if top < bottom {
                    buf.scroll_top = top;
                    buf.scroll_bottom = bottom;
                } else {
                    buf.scroll_top = 0;
                    buf.scroll_bottom = buf.rows - 1;
                }
                buf.cursor_row = 0;
                buf.cursor_col = 0;
                buf.wrap_next = false;
            }
            's' => {
                let pen = self.pen;
                let buf = self.active_mut();
                buf.saved = SavedCursor {
                    row: buf.cursor_row,
                    col: buf.cursor_col,
                    pen,
                };
            }
            'u' => {
                let saved = self.active().saved;
                let buf = self.active_mut();
                buf.cursor_row = saved.row.min(buf.rows - 1);
                buf.cursor_col = saved.col.min(buf.cols - 1);
                buf.wrap_next = false;
                self.pen = saved.pen;
            }
            'c' => {
                if p_zero(0) == 0 {
                    self.push_reply("\x1b[?1;2c");
                }
            }
            'n' => {
                if p_zero(0) == 6 {
                    let row = self.active().cursor_row + 1;
                    let col = self.active().cursor_col + 1;
                    self.push_reply(&format!("\x1b[{row};{col}R"));
                }
            }
            _ => {}
        }
    }
}

pub struct VtEngine {
    parser: Parser,
    state: State,
    shm: Option<ShmWriter>,
}

impl VtEngine {
    pub fn new(rows: usize, cols: usize, scrollback: usize, shm_path: Option<PathBuf>) -> Self {
        let rows = rows.max(1);
        let cols = cols.max(1);
        let shm = shm_path.and_then(|p| ShmWriter::create(p, rows as u32, cols as u32, scrollback as u32).ok());
        let mut engine = Self {
            parser: Parser::new(),
            state: State {
                normal: ScreenBuffer::new(rows, cols, scrollback),
                alternate: ScreenBuffer::new(rows, cols, 0),
                in_alternate: false,
                pen: Pen::default(),
                cursor_hidden: false,
                cursor_shape: 0,
                app_cursor: false,
                bracketed_paste: false,
                mouse_mode: 0,
                mouse_encoding: 0,
                colors: ScreenColors::default(),
                quiet: false,
                replies: Vec::new(),
                stream_offset: 0,
            },
            shm,
        };
        engine.publish_shm();
        engine
    }

    pub fn rows(&self) -> u32 {
        self.state.normal.rows as u32
    }

    pub fn cols(&self) -> u32 {
        self.state.normal.cols as u32
    }

    pub fn feed(&mut self, bytes: &[u8], quiet: bool, stream_offset: u64) {
        self.state.quiet = quiet;
        self.parser.advance(&mut self.state, bytes);
        self.state.quiet = false;
        self.state.stream_offset = stream_offset;
        self.publish_shm();
    }

    pub fn take_replies(&mut self) -> Vec<String> {
        std::mem::take(&mut self.state.replies)
    }

    pub fn resize(&mut self, rows: usize, cols: usize) {
        let rows = rows.max(1);
        let cols = cols.max(1);
        if rows == self.state.normal.rows && cols == self.state.normal.cols {
            return;
        }
        self.state.normal.resize(rows, cols);
        self.state.alternate.resize(rows, cols);
        if let Some(shm) = &mut self.shm {
            let _ = shm.ensure_capacity(rows as u32, cols as u32, self.state.normal.scrollback_cap as u32);
        }
        self.publish_shm();
    }

    pub fn clear(&mut self) {
        self.state.active_mut().clear_keeping_cursor_line();
        self.publish_shm();
    }

    pub fn set_colors(&mut self, colors: ScreenColors) {
        self.state.colors = colors;
    }

    /// Serializes the screen + up to `max_scrollback` history lines into ANSI escape sequences,
    /// fitting under `max_bytes` by reducing scrollback when needed.
    pub fn serialize(&self, max_scrollback: usize, max_bytes: usize) -> String {
        for sb in [max_scrollback, max_scrollback.min(500), 0] {
            let text = self.serialize_with_scrollback(sb);
            if max_bytes == 0 || text.len() <= max_bytes {
                return text;
            }
        }
        self.serialize_with_scrollback(0)
    }

    fn serialize_with_scrollback(&self, max_scrollback: usize) -> String {
        let mut out = String::with_capacity(4096);
        // 1. Normal screen (scrollback + visible rows)
        let norm = &self.state.normal;
        let sb_take = norm.scrollback.len().min(max_scrollback);
        let sb_start = norm.scrollback.len() - sb_take;
        let mut last_non_empty = 0usize;
        for (i, line) in norm.grid.iter().enumerate() {
            if line_trim_len(line) > 0 {
                last_non_empty = i + 1;
            }
        }
        let normal_rows = last_non_empty.max(if self.state.in_alternate { 0 } else { norm.cursor_row + 1 });
        let mut pen = Pen::default();
        for i in sb_start..norm.scrollback.len() {
            write_line(&mut out, &norm.scrollback[i], &mut pen);
            out.push_str("\r\n");
        }
        for r in 0..normal_rows {
            if r > 0 {
                out.push_str("\r\n");
            }
            write_line(&mut out, &norm.grid[r], &mut pen);
        }
        if !self.state.in_alternate {
            write_pen(&mut out, &mut pen, self.state.pen);
            let _ = write!(out, "\x1b[{};{}H", norm.cursor_row + 1, norm.cursor_col + 1);
        } else {
            // Save normal cursor, enter alternate screen with a clean pen so full-screen apps
            // never inherit the trailing pen colour.
            let _ = write!(out, "\x1b[{};{}H\x1b[?1049h\x1b[0m\x1b[H", norm.cursor_row + 1, norm.cursor_col + 1);
            pen = Pen::default();
            let alt = &self.state.alternate;
            for r in 0..alt.rows {
                if r > 0 {
                    out.push_str("\r\n");
                }
                write_line(&mut out, &alt.grid[r], &mut pen);
            }
            write_pen(&mut out, &mut pen, self.state.pen);
            let _ = write!(out, "\x1b[{};{}H", alt.cursor_row + 1, alt.cursor_col + 1);
        }

        // Unserialized state: cursor shape, visibility, mouse modes, bracketed paste, scroll region.
        if self.state.cursor_shape != 0 {
            let _ = write!(out, "\x1b[{} q", self.state.cursor_shape);
        }
        if self.state.cursor_hidden {
            out.push_str("\x1b[?25l");
        }
        if self.state.app_cursor {
            out.push_str("\x1b[?1h");
        }
        if self.state.bracketed_paste {
            out.push_str("\x1b[?2004h");
        }
        if self.state.mouse_mode != 0 {
            let _ = write!(out, "\x1b[?{}h", self.state.mouse_mode);
        }
        if self.state.mouse_encoding != 0 {
            let _ = write!(out, "\x1b[?{}h", self.state.mouse_encoding);
        }
        let act = self.state.active();
        if act.scroll_top != 0 || act.scroll_bottom != act.rows - 1 {
            let _ = write!(out, "\x1b7\x1b[{};{}r\x1b8", act.scroll_top + 1, act.scroll_bottom + 1);
        }
        out
    }

    fn publish_shm(&mut self) {
        let Some(shm) = &mut self.shm else { return };
        let st = &self.state;
        let act = st.active();
        let mut flags = 0u32;
        if st.in_alternate {
            flags |= FLAG_ALTERNATE;
        }
        if st.cursor_hidden {
            flags |= FLAG_CURSOR_HIDDEN;
        }
        if st.app_cursor {
            flags |= FLAG_APP_CURSOR;
        }
        if st.bracketed_paste {
            flags |= FLAG_BRACKETED_PASTE;
        }
        let sb_len = if st.in_alternate { 0 } else { act.scrollback.len() };
        let total = sb_len + act.rows;
        let cursor_row = act.cursor_row as u32;
        shm.write_frame(
            act.rows as u32,
            act.cols as u32,
            flags,
            cursor_row,
            act.cursor_col as u32,
            st.cursor_shape,
            st.stream_offset,
            total as u32,
            |idx, dst| {
                let src = if idx < sb_len {
                    &act.scrollback[idx]
                } else {
                    &act.grid[idx - sb_len]
                };
                let n = dst.len().min(src.len());
                dst[..n].copy_from_slice(&src[..n]);
                if n < dst.len() {
                    dst[n..].fill(ShmCell::BLANK);
                }
            },
        );
    }
}

fn char_width(ch: char) -> usize {
    let cp = ch as u32;
    if cp >= 0x1F300 && cp <= 0x1FAFF {
        return 2;
    }
    ch.width().unwrap_or(0)
}

fn x_rgb(hex: &str) -> String {
    let h = hex.trim().strip_prefix('#').unwrap_or(hex.trim());
    if h.len() != 6 || !h.bytes().all(|b| b.is_ascii_hexdigit()) {
        return "rgb:0000/0000/0000".into();
    }
    let l = h.to_ascii_lowercase();
    format!("rgb:{0}{0}/{1}{1}/{2}{2}", &l[0..2], &l[2..4], &l[4..6])
}

fn line_trim_len(line: &[ShmCell]) -> usize {
    let mut end = line.len();
    while end > 0 {
        let c = line[end - 1];
        if c.ch == ' ' as u32 && c.fg == COLOR_DEFAULT && c.bg == COLOR_DEFAULT && c.attrs == 0 {
            end -= 1;
        } else {
            break;
        }
    }
    end
}

fn write_line(out: &mut String, line: &[ShmCell], pen: &mut Pen) {
    let end = line_trim_len(line);
    for cell in &line[..end] {
        if cell.attrs & ATTR_WIDE_CONT != 0 {
            continue;
        }
        let target = Pen {
            fg: cell.fg,
            bg: cell.bg,
            attrs: cell.attrs & !(ATTR_WIDE | ATTR_WIDE_CONT),
        };
        write_pen(out, pen, target);
        if let Some(ch) = char::from_u32(cell.ch) {
            out.push(ch);
        }
    }
}

fn write_pen(out: &mut String, cur: &mut Pen, target: Pen) {
    if cur.fg == target.fg && cur.bg == target.bg && cur.attrs == target.attrs {
        return;
    }
    if target.fg == COLOR_DEFAULT && target.bg == COLOR_DEFAULT && target.attrs == 0 {
        out.push_str("\x1b[0m");
        *cur = target;
        return;
    }
    out.push_str("\x1b[0");
    if target.attrs & ATTR_BOLD != 0 { out.push_str(";1"); }
    if target.attrs & ATTR_DIM != 0 { out.push_str(";2"); }
    if target.attrs & ATTR_ITALIC != 0 { out.push_str(";3"); }
    if target.attrs & ATTR_UNDERLINE != 0 { out.push_str(";4"); }
    if target.attrs & ATTR_INVERSE != 0 { out.push_str(";7"); }
    if target.attrs & ATTR_STRIKE != 0 { out.push_str(";9"); }
    match unpack_color(target.fg) {
        UnpackedColor::Default => {}
        UnpackedColor::Indexed(i) if i < 8 => { let _ = write!(out, ";{}", 30 + i); }
        UnpackedColor::Indexed(i) if i < 16 => { let _ = write!(out, ";{}", 90 + (i - 8)); }
        UnpackedColor::Indexed(i) => { let _ = write!(out, ";38;5;{i}"); }
        UnpackedColor::Rgb(r, g, b) => { let _ = write!(out, ";38;2;{r};{g};{b}"); }
    }
    match unpack_color(target.bg) {
        UnpackedColor::Default => {}
        UnpackedColor::Indexed(i) if i < 8 => { let _ = write!(out, ";{}", 40 + i); }
        UnpackedColor::Indexed(i) if i < 16 => { let _ = write!(out, ";{}", 100 + (i - 8)); }
        UnpackedColor::Indexed(i) => { let _ = write!(out, ";48;5;{i}"); }
        UnpackedColor::Rgb(r, g, b) => { let _ = write!(out, ";48;2;{r};{g};{b}"); }
    }
    out.push('m');
    *cur = target;
}
