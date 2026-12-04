//! C-ABI entrypoints exported from `libdeskfolk_vt_shm` for Bun FFI (`bun:ffi`).

use std::path::PathBuf;
use std::slice;

use crate::emulator::{ScreenColors, VtEngine};

pub struct VtHandle {
    engine: VtEngine,
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn vt_create(
    rows: u32,
    cols: u32,
    scrollback: u32,
    shm_path_ptr: *const u8,
    shm_path_len: usize,
) -> *mut VtHandle {
    let shm_path = if !shm_path_ptr.is_null() && shm_path_len > 0 {
        let bytes = unsafe { slice::from_raw_parts(shm_path_ptr, shm_path_len) };
        std::str::from_utf8(bytes).ok().map(PathBuf::from)
    } else {
        None
    };
    Box::into_raw(Box::new(VtHandle {
        engine: VtEngine::new(rows as usize, cols as usize, scrollback as usize, shm_path),
    }))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn vt_destroy(handle: *mut VtHandle) {
    if !handle.is_null() {
        unsafe {
            drop(Box::from_raw(handle));
        }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn vt_feed(
    handle: *mut VtHandle,
    data: *const u8,
    len: usize,
    quiet: u8,
    stream_offset: u64,
) {
    if handle.is_null() {
        return;
    }
    let h = unsafe { &mut *handle };
    let bytes = if data.is_null() || len == 0 {
        &[]
    } else {
        unsafe { slice::from_raw_parts(data, len) }
    };
    h.engine.feed(bytes, quiet != 0, stream_offset);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn vt_take_replies(handle: *mut VtHandle, out_len: *mut usize) -> *mut u8 {
    if handle.is_null() || out_len.is_null() {
        return std::ptr::null_mut();
    }
    let h = unsafe { &mut *handle };
    let replies = h.engine.take_replies();
    if replies.is_empty() {
        unsafe { *out_len = 0 };
        return std::ptr::null_mut();
    }
    let cap: usize = replies.iter().map(|s| 4 + s.len()).sum();
    let mut packed = Vec::with_capacity(cap);
    for reply in replies {
        let bytes = reply.as_bytes();
        packed.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        packed.extend_from_slice(bytes);
    }
    alloc_out_buf(packed, out_len)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn vt_resize(handle: *mut VtHandle, rows: u32, cols: u32) {
    if handle.is_null() {
        return;
    }
    unsafe { &mut *handle }.engine.resize(rows as usize, cols as usize);
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn vt_clear(handle: *mut VtHandle) {
    if handle.is_null() {
        return;
    }
    unsafe { &mut *handle }.engine.clear();
}

/// Sets terminal colours from a compact line-delimited format:
/// line 0 = foreground (`#rrggbb` or empty), line 1 = background, line 2 = cursor,
/// lines 3..19 = palette 0..15.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vt_set_colors(handle: *mut VtHandle, ptr: *const u8, len: usize) {
    if handle.is_null() || ptr.is_null() || len == 0 {
        return;
    }
    let bytes = unsafe { slice::from_raw_parts(ptr, len) };
    let Ok(text) = std::str::from_utf8(bytes) else { return };
    let mut lines = text.split('\n');
    let next = |l: &mut std::str::Split<'_, char>| -> Option<String> {
        let s = l.next()?.trim();
        if s.is_empty() { None } else { Some(s.to_owned()) }
    };
    let foreground = next(&mut lines);
    let background = next(&mut lines);
    let cursor = next(&mut lines);
    let mut palette = Vec::with_capacity(16);
    for _ in 0..16 {
        palette.push(next(&mut lines));
    }
    unsafe { &mut *handle }.engine.set_colors(ScreenColors {
        foreground,
        background,
        cursor,
        palette,
    });
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn vt_serialize(
    handle: *mut VtHandle,
    max_scrollback: u32,
    max_bytes: usize,
    out_len: *mut usize,
) -> *mut u8 {
    if handle.is_null() || out_len.is_null() {
        return std::ptr::null_mut();
    }
    let h = unsafe { &*handle };
    let text = h.engine.serialize(max_scrollback as usize, max_bytes);
    alloc_out_buf(text.into_bytes(), out_len)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn vt_rows(handle: *mut VtHandle) -> u32 {
    if handle.is_null() { 0 } else { unsafe { &*handle }.engine.rows() }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn vt_cols(handle: *mut VtHandle) -> u32 {
    if handle.is_null() { 0 } else { unsafe { &*handle }.engine.cols() }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn vt_free_buf(ptr: *mut u8, len: usize) {
    if !ptr.is_null() && len > 0 {
        unsafe {
            let _ = Box::from_raw(slice::from_raw_parts_mut(ptr, len));
        }
    }
}

fn alloc_out_buf(bytes: Vec<u8>, out_len: *mut usize) -> *mut u8 {
    if bytes.is_empty() {
        unsafe { *out_len = 0 };
        return std::ptr::null_mut();
    }
    let boxed: Box<[u8]> = bytes.into_boxed_slice();
    let len = boxed.len();
    let ptr = Box::into_raw(boxed) as *mut u8;
    unsafe { *out_len = len };
    ptr
}
