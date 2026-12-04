//! Lock-free seqlock shared-memory cell grid shared between Bun daemon (writer) and NSH (reader).
//!
//! Layout of `<shm_path>` (file mode `0600` on Unix):
//! - Bytes `0..64`: [`ShmHeader`] (`#[repr(C)]`, 64 bytes) with `seq: AtomicU64`.
//!   - Odd `seq` => writer is updating the grid.
//!   - Even `seq` => grid is consistent.
//!   - Reader loads `seq1` (Acquire), reads header/cells, loads `seq2` (Acquire); if `seq1 == seq2`
//!     and even, the read is guaranteed tear-free with zero mutexes and zero deadlock risk even if
//!     the writer is `SIGKILL`'d mid-update.
//! - Bytes `64..`: `capacity_lines * stride_cols` [`ShmCell`] entries (16 bytes each), stored in
//!   display order `0..total_lines` (oldest scrollback at index 0, active screen at the tail).
//!
//! When a terminal resizes past `stride_cols` or `capacity_lines`, the writer creates a new sibling
//! file, atomically renames it over `<shm_path>`, and sets `FLAG_REMAP` on the old mapping's header
//! so readers reopen cleanly without ever hitting `SIGBUS`.

use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};

use memmap2::{Mmap, MmapMut};

pub const SHM_MAGIC: [u8; 8] = *b"DFVTSHM1";
pub const SHM_VERSION: u32 = 1;

pub const FLAG_ALTERNATE: u32 = 1 << 0;
pub const FLAG_CURSOR_HIDDEN: u32 = 1 << 1;
pub const FLAG_APP_CURSOR: u32 = 1 << 2;
pub const FLAG_BRACKETED_PASTE: u32 = 1 << 3;
pub const FLAG_EXITED: u32 = 1 << 4;
pub const FLAG_REMAP: u32 = 1 << 5;

pub const ATTR_BOLD: u16 = 1 << 0;
pub const ATTR_DIM: u16 = 1 << 1;
pub const ATTR_ITALIC: u16 = 1 << 2;
pub const ATTR_UNDERLINE: u16 = 1 << 3;
pub const ATTR_INVERSE: u16 = 1 << 4;
pub const ATTR_STRIKE: u16 = 1 << 5;
pub const ATTR_WIDE: u16 = 1 << 6;
pub const ATTR_WIDE_CONT: u16 = 1 << 7;

pub const COLOR_DEFAULT: u32 = 0;
pub const COLOR_TAG_INDEXED: u32 = 1 << 24;
pub const COLOR_TAG_RGB: u32 = 2 << 24;

#[inline]
pub const fn pack_indexed(idx: u8) -> u32 {
    COLOR_TAG_INDEXED | (idx as u32)
}

#[inline]
pub const fn pack_rgb(r: u8, g: u8, b: u8) -> u32 {
    COLOR_TAG_RGB | ((r as u32) << 16) | ((g as u32) << 8) | (b as u32)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UnpackedColor {
    Default,
    Indexed(u8),
    Rgb(u8, u8, u8),
}

#[inline]
pub const fn unpack_color(packed: u32) -> UnpackedColor {
    match packed >> 24 {
        1 => UnpackedColor::Indexed((packed & 0xff) as u8),
        2 => UnpackedColor::Rgb(
            ((packed >> 16) & 0xff) as u8,
            ((packed >> 8) & 0xff) as u8,
            (packed & 0xff) as u8,
        ),
        _ => UnpackedColor::Default,
    }
}

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ShmCell {
    pub ch: u32,
    pub fg: u32,
    pub bg: u32,
    pub attrs: u16,
    pub pad: u16,
}

impl Default for ShmCell {
    fn default() -> Self {
        Self::BLANK
    }
}

impl ShmCell {
    pub const BLANK: Self = Self {
        ch: ' ' as u32,
        fg: COLOR_DEFAULT,
        bg: COLOR_DEFAULT,
        attrs: 0,
        pad: 0,
    };
}

#[repr(C)]
pub struct ShmHeader {
    pub magic: [u8; 8],
    pub version: u32,
    pub flags: AtomicU32,
    pub seq: AtomicU64,
    pub rows: u32,
    pub cols: u32,
    pub stride_cols: u32,
    pub capacity_lines: u32,
    pub total_lines: u32,
    pub cursor_row: u32,
    pub cursor_col: u32,
    pub cursor_shape: u32,
    pub stream_offset: u64,
}

const _: () = assert!(std::mem::size_of::<ShmHeader>() == 64);
const _: () = assert!(std::mem::size_of::<ShmCell>() == 16);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HeaderSnapshot {
    pub seq: u64,
    pub flags: u32,
    pub rows: u32,
    pub cols: u32,
    pub stride_cols: u32,
    pub total_lines: u32,
    pub cursor_row: u32,
    pub cursor_col: u32,
    pub cursor_shape: u32,
    pub stream_offset: u64,
}

fn byte_size(capacity_lines: u32, stride_cols: u32) -> usize {
    std::mem::size_of::<ShmHeader>()
        + (capacity_lines as usize) * (stride_cols as usize) * std::mem::size_of::<ShmCell>()
}

fn create_shm_file(path: &Path, size: usize) -> std::io::Result<File> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut opts = OpenOptions::new();
    opts.read(true).write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let file = opts.open(path)?;
    file.set_len(size as u64)?;
    Ok(file)
}

pub struct ShmWriter {
    path: PathBuf,
    mmap: Option<MmapMut>,
    stride_cols: u32,
    capacity_lines: u32,
    remap_seq: u64,
}

fn gen_path(base: &Path, epoch: u64) -> PathBuf {
    if epoch == 0 {
        return base.to_path_buf();
    }
    let mut os = base.as_os_str().to_os_string();
    os.push(format!(".g{epoch}"));
    PathBuf::from(os)
}

impl ShmWriter {
    pub fn create(path: PathBuf, rows: u32, cols: u32, scrollback: u32) -> std::io::Result<Self> {
        let stride_cols = cols.max(120);
        let capacity_lines = rows.saturating_add(scrollback).max(rows);
        let size = byte_size(capacity_lines, stride_cols);
        let file = create_shm_file(&path, size)?;
        // SAFETY: freshly created private file owned by this writer; size matches header + grid.
        let mut mmap = unsafe { MmapMut::map_mut(&file)? };
        init_header(&mut mmap, rows, cols, stride_cols, capacity_lines);
        Ok(Self {
            path,
            mmap: Some(mmap),
            stride_cols,
            capacity_lines,
            remap_seq: 0,
        })
    }

    pub fn ensure_capacity(&mut self, rows: u32, cols: u32, scrollback: u32) -> std::io::Result<()> {
        let need_lines = rows.saturating_add(scrollback).max(rows);
        if cols <= self.stride_cols && need_lines <= self.capacity_lines {
            return Ok(());
        }
        let new_stride = cols.max(self.stride_cols);
        let new_cap = need_lines.max(self.capacity_lines);
        let size = byte_size(new_cap, new_stride);
        self.remap_seq += 1;
        let next_gen = self.remap_seq;

        #[cfg(unix)]
        let (target_path, remap_flag) = {
            let tmp = self.path.with_extension(format!("shm.tmp.{next_gen}"));
            (tmp, FLAG_REMAP)
        };
        #[cfg(not(unix))]
        let (target_path, remap_flag) = {
            // Windows cannot rename over or unlink a file while any reader holds a mapping on it,
            // so each resize publishes a sibling generation file and advertises its number in the
            // upper bits of `flags` alongside `FLAG_REMAP`.
            let next = gen_path(&self.path, next_gen);
            let encoded = FLAG_REMAP | (((next_gen as u32) & 0x00ff_ffff) << 8);
            (next, encoded)
        };

        let file = create_shm_file(&target_path, size)?;
        // SAFETY: freshly created private file sized to match header + grid.
        let mut new_mmap = unsafe { MmapMut::map_mut(&file)? };
        init_header(&mut new_mmap, rows, cols, new_stride, new_cap);
        // Carry over an even generation higher than the old one so readers always see change.
        let old_seq = self.header().seq.load(Ordering::Acquire);
        let next_even = (old_seq + 2) & !1u64;
        header_mut(&mut new_mmap).seq.store(next_even, Ordering::Release);
        #[cfg(unix)]
        fs::rename(&target_path, &self.path)?;
        // Signal any existing reader on the old mapping to reopen and remap.
        self.header().flags.fetch_or(remap_flag, Ordering::Release);
        self.header().seq.fetch_add(2, Ordering::Release);
        self.mmap = Some(new_mmap);
        self.stride_cols = new_stride;
        self.capacity_lines = new_cap;
        #[cfg(not(unix))]
        if next_gen >= 2 {
            let _ = fs::remove_file(gen_path(&self.path, next_gen - 2));
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn write_frame<F>(
        &mut self,
        rows: u32,
        cols: u32,
        flags: u32,
        cursor_row: u32,
        cursor_col: u32,
        cursor_shape: u32,
        stream_offset: u64,
        total_lines: u32,
        mut fill_line: F,
    ) where
        F: FnMut(usize, &mut [ShmCell]),
    {
        let stride = self.stride_cols as usize;
        let cap = self.capacity_lines as usize;
        let clamped_lines = (total_lines as usize).min(cap);
        let clamped_cols = (cols as usize).min(stride);

        let mmap = self.mmap.as_mut().expect("shm writer active");
        let hdr = header_mut(mmap);
        // Odd seq announces write in progress.
        let cur = hdr.seq.load(Ordering::Relaxed);
        let writing = (cur | 1).wrapping_add(if cur & 1 == 1 { 2 } else { 0 });
        hdr.seq.store(writing, Ordering::Release);

        hdr.rows = rows;
        hdr.cols = cols;
        hdr.total_lines = clamped_lines as u32;
        hdr.cursor_row = cursor_row;
        hdr.cursor_col = cursor_col;
        hdr.cursor_shape = cursor_shape;
        hdr.stream_offset = stream_offset;
        hdr.flags.store(flags & !FLAG_REMAP, Ordering::Relaxed);

        let cells_ptr = unsafe {
            mmap.as_mut_ptr()
                .add(std::mem::size_of::<ShmHeader>()) as *mut ShmCell
        };
        for line_idx in 0..clamped_lines {
            let row_slice = unsafe { std::slice::from_raw_parts_mut(cells_ptr.add(line_idx * stride), clamped_cols) };
            fill_line(line_idx, row_slice);
        }

        // Even seq publishes the consistent frame.
        header_mut(mmap)
            .seq
            .store(writing.wrapping_add(1), Ordering::Release);
    }

    fn header(&self) -> &ShmHeader {
        // SAFETY: `self.mmap` is >= 64 bytes and 8-byte aligned (page aligned).
        unsafe { &*(self.mmap.as_ref().expect("shm writer active").as_ptr() as *const ShmHeader) }
    }
}

impl Drop for ShmWriter {
    fn drop(&mut self) {
        if let Some(mmap) = &self.mmap {
            // SAFETY: `mmap` is >= 64 bytes and page-aligned.
            let hdr = unsafe { &*(mmap.as_ptr() as *const ShmHeader) };
            hdr.flags.fetch_or(FLAG_EXITED, Ordering::Release);
        }
        // Unmap before removing files so Windows releases our section handle first.
        self.mmap = None;
        let _ = fs::remove_file(&self.path);
        for g in 1..=self.remap_seq {
            let _ = fs::remove_file(gen_path(&self.path, g));
        }
    }
}

fn init_header(mmap: &mut MmapMut, rows: u32, cols: u32, stride_cols: u32, capacity_lines: u32) {
    let hdr = header_mut(mmap);
    hdr.magic = SHM_MAGIC;
    hdr.version = SHM_VERSION;
    hdr.flags.store(0, Ordering::Relaxed);
    hdr.seq.store(2, Ordering::Release);
    hdr.rows = rows;
    hdr.cols = cols;
    hdr.stride_cols = stride_cols;
    hdr.capacity_lines = capacity_lines;
    hdr.total_lines = rows;
    hdr.cursor_row = 0;
    hdr.cursor_col = 0;
    hdr.cursor_shape = 0;
    hdr.stream_offset = 0;
}

fn header_mut(mmap: &mut MmapMut) -> &mut ShmHeader {
    // SAFETY: `mmap` is page-aligned and sized to at least `size_of::<ShmHeader>()`.
    unsafe { &mut *(mmap.as_mut_ptr() as *mut ShmHeader) }
}

pub struct ShmReader {
    path: PathBuf,
    mmap: Mmap,
}

impl ShmReader {
    pub fn open(path: impl Into<PathBuf>) -> std::io::Result<Self> {
        let path = path.into();
        let mmap = map_readonly(&path)?;
        Ok(Self { path, mmap })
    }

    fn try_remap_if_needed(&mut self) {
        for _ in 0..8 {
            let flags = self.header().flags.load(Ordering::Acquire);
            if flags & FLAG_REMAP == 0 {
                break;
            }
            let epoch = (flags >> 8) as u64;
            let target = gen_path(&self.path, epoch);
            match map_readonly(&target) {
                Ok(fresh) => self.mmap = fresh,
                Err(_) => break,
            }
        }
    }

    fn header(&self) -> &ShmHeader {
        // SAFETY: validated in `map_readonly` to have length >= `size_of::<ShmHeader>()`.
        unsafe { &*(self.mmap.as_ptr() as *const ShmHeader) }
    }

    pub fn generation(&mut self) -> u64 {
        self.try_remap_if_needed();
        self.header().seq.load(Ordering::Acquire)
    }

    pub fn header_snapshot(&mut self) -> HeaderSnapshot {
        self.try_remap_if_needed();
        for _ in 0..64 {
            let hdr = self.header();
            let seq1 = hdr.seq.load(Ordering::Acquire);
            if seq1 & 1 != 0 {
                std::hint::spin_loop();
                continue;
            }
            let snap = HeaderSnapshot {
                seq: seq1,
                flags: hdr.flags.load(Ordering::Relaxed),
                rows: hdr.rows,
                cols: hdr.cols,
                stride_cols: hdr.stride_cols,
                total_lines: hdr.total_lines,
                cursor_row: hdr.cursor_row,
                cursor_col: hdr.cursor_col,
                cursor_shape: hdr.cursor_shape,
                stream_offset: hdr.stream_offset,
            };
            let seq2 = hdr.seq.load(Ordering::Acquire);
            if seq1 == seq2 {
                return snap;
            }
        }
        let hdr = self.header();
        HeaderSnapshot {
            seq: hdr.seq.load(Ordering::Acquire),
            flags: hdr.flags.load(Ordering::Relaxed),
            rows: hdr.rows,
            cols: hdr.cols,
            stride_cols: hdr.stride_cols,
            total_lines: hdr.total_lines,
            cursor_row: hdr.cursor_row,
            cursor_col: hdr.cursor_col,
            cursor_shape: hdr.cursor_shape,
            stream_offset: hdr.stream_offset,
        }
    }

    /// Reads line `index` (`0..total_lines`) tear-free using the lock-free seqlock.
    pub fn read_line(&mut self, index: usize, out: &mut Vec<ShmCell>) -> bool {
        self.try_remap_if_needed();
        for _ in 0..64 {
            let hdr = self.header();
            let seq1 = hdr.seq.load(Ordering::Acquire);
            if seq1 & 1 != 0 {
                std::hint::spin_loop();
                continue;
            }
            let total = hdr.total_lines as usize;
            let cols = hdr.cols as usize;
            let stride = hdr.stride_cols as usize;
            let cap = hdr.capacity_lines as usize;
            if index >= total || index >= cap || cols > stride {
                out.clear();
                return false;
            }
            let byte_end = byte_size(cap as u32, stride as u32);
            if self.mmap.len() < byte_end {
                out.clear();
                return false;
            }
            let cells_ptr = unsafe {
                self.mmap
                    .as_ptr()
                    .add(std::mem::size_of::<ShmHeader>()) as *const ShmCell
            };
            let row_slice = unsafe { std::slice::from_raw_parts(cells_ptr.add(index * stride), cols) };
            out.clear();
            out.extend_from_slice(row_slice);
            let seq2 = hdr.seq.load(Ordering::Acquire);
            if seq1 == seq2 {
                return true;
            }
        }
        false
    }
}

fn map_readonly(path: &Path) -> std::io::Result<Mmap> {
    let file = File::open(path)?;
    let len = file.metadata()?.len() as usize;
    if len < std::mem::size_of::<ShmHeader>() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "shm file too small",
        ));
    }
    // SAFETY: writer never truncates an existing inode (resize uses atomic rename of a new file);
    // reads are guarded by the seqlock generation counter.
    let mmap = unsafe { Mmap::map(&file)? };
    let hdr = unsafe { &*(mmap.as_ptr() as *const ShmHeader) };
    if hdr.magic != SHM_MAGIC || hdr.version != SHM_VERSION {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "invalid shm magic or version",
        ));
    }
    Ok(mmap)
}
