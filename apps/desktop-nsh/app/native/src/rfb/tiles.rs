//! The framebuffer (RGBA) and the 256x256 tile grid that tells the UI what changed.

pub const TILE: usize = 256;

/// A changed tile, encoded for the UI.
pub struct DirtyTile {
    pub x: usize,
    pub y: usize,
    pub w: usize,
    pub h: usize,
    pub bmp: Vec<u8>,
}

pub struct Framebuffer {
    pub w: usize,
    pub h: usize,
    pub rgba: Vec<u8>,
    dirty: Vec<bool>,
    tiles_x: usize,
    tiles_y: usize,
}

impl Framebuffer {
    pub fn empty() -> Self {
        Framebuffer { w: 0, h: 0, rgba: Vec::new(), dirty: Vec::new(), tiles_x: 0, tiles_y: 0 }
    }

    /// Resizes, keeping what overlaps at the top left (as noVNC's display does) and dirtying every tile.
    pub fn resize(&mut self, w: usize, h: usize) {
        let mut rgba = vec![0u8; w * h * 4];
        for px in rgba.chunks_exact_mut(4) {
            px[3] = 255;
        }
        let (cw, ch) = (self.w.min(w), self.h.min(h));
        for y in 0..ch {
            rgba[y * w * 4..(y * w + cw) * 4].copy_from_slice(&self.rgba[y * self.w * 4..(y * self.w + cw) * 4]);
        }
        self.w = w;
        self.h = h;
        self.rgba = rgba;
        self.tiles_x = w.div_ceil(TILE);
        self.tiles_y = h.div_ceil(TILE);
        self.dirty = vec![true; self.tiles_x * self.tiles_y];
    }

    /// Marks the tiles a (clipped) rectangle touches.
    pub fn mark(&mut self, x: usize, y: usize, w: usize, h: usize) {
        if w == 0 || h == 0 || x >= self.w || y >= self.h {
            return;
        }
        let x1 = (x + w).min(self.w);
        let y1 = (y + h).min(self.h);
        for ty in y / TILE..=(y1 - 1) / TILE {
            for tx in x / TILE..=(x1 - 1) / TILE {
                self.dirty[ty * self.tiles_x + tx] = true;
            }
        }
    }

    /// Clips a rectangle to the framebuffer; `None` when nothing is left.
    fn clip(&self, x: usize, y: usize, w: usize, h: usize) -> Option<(usize, usize, usize, usize)> {
        if x >= self.w || y >= self.h || w == 0 || h == 0 {
            return None;
        }
        Some((x, y, w.min(self.w - x), h.min(self.h - y)))
    }

    pub fn fill_rect(&mut self, x: usize, y: usize, w: usize, h: usize, rgb: [u8; 3]) {
        let Some((x, y, cw, ch)) = self.clip(x, y, w, h) else { return };
        for row in y..y + ch {
            for px in self.rgba[(row * self.w + x) * 4..(row * self.w + x + cw) * 4].chunks_exact_mut(4) {
                px[..3].copy_from_slice(&rgb);
                px[3] = 255;
            }
        }
        self.mark(x, y, cw, ch);
    }

    /// Draws RGBA pixels (`w` wide, `h` high); the alpha is forced opaque.
    pub fn blit(&mut self, x: usize, y: usize, w: usize, h: usize, data: &[u8]) {
        if data.len() < w * h * 4 {
            return;
        }
        let Some((x, y, cw, ch)) = self.clip(x, y, w, h) else { return };
        for row in 0..ch {
            let src = &data[row * w * 4..(row * w + cw) * 4];
            let dst = &mut self.rgba[((y + row) * self.w + x) * 4..((y + row) * self.w + x + cw) * 4];
            dst.copy_from_slice(src);
            for px in dst.chunks_exact_mut(4) {
                px[3] = 255;
            }
        }
        self.mark(x, y, cw, ch);
    }

    /// Draws tightly packed RGB pixels directly into the framebuffer without an intermediate buffer.
    pub fn blit_rgb(&mut self, x: usize, y: usize, w: usize, h: usize, rgb: &[u8]) {
        if rgb.len() < w * h * 3 {
            return;
        }
        let Some((x, y, cw, ch)) = self.clip(x, y, w, h) else { return };
        for row in 0..ch {
            let src = &rgb[row * w * 3..(row * w + cw) * 3];
            let dst = &mut self.rgba[((y + row) * self.w + x) * 4..((y + row) * self.w + x + cw) * 4];
            for (s, d) in src.chunks_exact(3).zip(dst.chunks_exact_mut(4)) {
                d[0] = s[0];
                d[1] = s[1];
                d[2] = s[2];
                d[3] = 255;
            }
        }
        self.mark(x, y, cw, ch);
    }

    pub fn copy_rect(&mut self, sx: usize, sy: usize, dx: usize, dy: usize, w: usize, h: usize) {
        if sx >= self.w || sy >= self.h || dx >= self.w || dy >= self.h {
            return;
        }
        let w = w.min(self.w - sx).min(self.w - dx);
        let h = h.min(self.h - sy).min(self.h - dy);
        if w == 0 || h == 0 {
            return;
        }
        let mut region = Vec::with_capacity(w * h * 4);
        for row in 0..h {
            region.extend_from_slice(&self.rgba[((sy + row) * self.w + sx) * 4..((sy + row) * self.w + sx + w) * 4]);
        }
        for row in 0..h {
            self.rgba[((dy + row) * self.w + dx) * 4..((dy + row) * self.w + dx + w) * 4]
                .copy_from_slice(&region[row * w * 4..(row + 1) * w * 4]);
        }
        self.mark(dx, dy, w, h);
    }

    /// Marks every tile dirty so the next draw repaints the full framebuffer.
    pub fn invalidate_all(&mut self) {
        self.dirty.fill(true);
    }

    /// Packs changed 256x256 tiles as raw RGBA into a big-endian binary buffer:
    /// `[count:u32be]` followed by `[x:u32be][y:u32be][w:u32be][h:u32be][rgba: w*h*4]` per tile.
    /// When `max_bytes > 0`, stops before exceeding the budget while always taking at least one tile
    /// so forward progress is guaranteed.
    pub fn take_dirty_rgba(&mut self, max_bytes: usize) -> Vec<u8> {
        let mut selected: Vec<(usize, usize, usize, usize, usize)> = Vec::new();
        let mut payload_bytes = 0usize;
        'rows: for ty in 0..self.tiles_y {
            for tx in 0..self.tiles_x {
                let slot = ty * self.tiles_x + tx;
                if !self.dirty[slot] {
                    continue;
                }
                let (x, y) = (tx * TILE, ty * TILE);
                let (w, h) = (TILE.min(self.w - x), TILE.min(self.h - y));
                let entry_bytes = 16 + w * h * 4;
                if max_bytes > 0 && !selected.is_empty() && payload_bytes + entry_bytes > max_bytes {
                    break 'rows;
                }
                self.dirty[slot] = false;
                payload_bytes += entry_bytes;
                selected.push((slot, x, y, w, h));
            }
        }
        if selected.is_empty() {
            return Vec::new();
        }
        let mut out = Vec::with_capacity(4 + payload_bytes);
        out.extend_from_slice(&(selected.len() as u32).to_be_bytes());
        for (_, x, y, w, h) in selected {
            out.extend_from_slice(&(x as u32).to_be_bytes());
            out.extend_from_slice(&(y as u32).to_be_bytes());
            out.extend_from_slice(&(w as u32).to_be_bytes());
            out.extend_from_slice(&(h as u32).to_be_bytes());
            for row in y..y + h {
                let start = (row * self.w + x) * 4;
                out.extend_from_slice(&self.rgba[start..start + w * 4]);
            }
        }
        out
    }

    /// The tiles changed since the last call, as BMPs; clears the dirty set.
    pub fn take_dirty(&mut self) -> Vec<DirtyTile> {
        let mut out = Vec::new();
        for ty in 0..self.tiles_y {
            for tx in 0..self.tiles_x {
                let slot = ty * self.tiles_x + tx;
                if !self.dirty[slot] {
                    continue;
                }
                self.dirty[slot] = false;
                let (x, y) = (tx * TILE, ty * TILE);
                let (w, h) = (TILE.min(self.w - x), TILE.min(self.h - y));
                out.push(DirtyTile { x, y, w, h, bmp: self.encode_bmp(x, y, w, h) });
            }
        }
        out
    }

    /// 14-byte file header, 40-byte BITMAPINFOHEADER, 32bpp BGRA rows top-down (negative height).
    fn encode_bmp(&self, x: usize, y: usize, w: usize, h: usize) -> Vec<u8> {
        let image = w * h * 4;
        let mut bmp = Vec::with_capacity(54 + image);
        bmp.extend_from_slice(b"BM");
        bmp.extend_from_slice(&((54 + image) as u32).to_le_bytes());
        bmp.extend_from_slice(&[0; 4]);
        bmp.extend_from_slice(&54u32.to_le_bytes());
        bmp.extend_from_slice(&40u32.to_le_bytes());
        bmp.extend_from_slice(&(w as i32).to_le_bytes());
        bmp.extend_from_slice(&(-(h as i32)).to_le_bytes());
        bmp.extend_from_slice(&1u16.to_le_bytes());
        bmp.extend_from_slice(&32u16.to_le_bytes());
        bmp.extend_from_slice(&0u32.to_le_bytes());
        bmp.extend_from_slice(&(image as u32).to_le_bytes());
        bmp.extend_from_slice(&[0; 16]);
        for row in y..y + h {
            for px in self.rgba[(row * self.w + x) * 4..(row * self.w + x + w) * 4].chunks_exact(4) {
                bmp.extend_from_slice(&[px[2], px[1], px[0], 255]);
            }
        }
        bmp
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn take_dirty_rgba_drains_full_5k_framebuffer_in_row_order_without_skipping() {
        let mut fb = Framebuffer::empty();
        fb.resize(5120, 2880);
        fb.fill_rect(0, 0, 5120, 2880, [12, 34, 56]);
        let budget = 6 * 1024 * 1024;
        let mut seen = Vec::new();
        let mut passes = 0usize;
        loop {
            let chunk = fb.take_dirty_rgba(budget);
            if chunk.is_empty() {
                break;
            }
            passes += 1;
            let count = u32::from_be_bytes(chunk[0..4].try_into().unwrap()) as usize;
            assert!(count > 0);
            let mut pos = 4usize;
            for _ in 0..count {
                let x = u32::from_be_bytes(chunk[pos..pos + 4].try_into().unwrap()) as usize;
                let y = u32::from_be_bytes(chunk[pos + 4..pos + 8].try_into().unwrap()) as usize;
                let w = u32::from_be_bytes(chunk[pos + 8..pos + 12].try_into().unwrap()) as usize;
                let h = u32::from_be_bytes(chunk[pos + 12..pos + 16].try_into().unwrap()) as usize;
                pos += 16 + w * h * 4;
                seen.push((x, y, w, h));
            }
            assert_eq!(pos, chunk.len());
            assert!(passes <= 32, "drain should complete in bounded passes");
        }
        // 5120/256 = 20 columns, ceil(2880/256) = 12 rows => 240 tiles total, strictly in (y, x) order.
        assert_eq!(seen.len(), 240);
        assert!(passes >= 10);
        for i in 1..seen.len() {
            assert!(
                (seen[i - 1].1, seen[i - 1].0) < (seen[i].1, seen[i].0),
                "tiles must drain strictly in row-major order"
            );
        }
        assert!(fb.take_dirty_rgba(budget).is_empty());
    }
}
