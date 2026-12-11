//! PDF on every target, without a web view or a platform library: `hayro` (pure Rust) parses the
//! file and renders a page to a bitmap on demand, handed to an `Image` as a PNG data URL. The file
//! comes from the runtime (`/v1/workspace/file`), fetched here so its bytes never pass through JS.
//!
//! Besides pixels the module reads a page back, all in coordinates normalised to the page as it is
//! shown (0–1, origin at the top left, `y` down, the page's `/Rotate` applied):
//!
//! - `pdf_page_text` — the page's text as runs `{s, x, y, w, h, a, e}` (text, box, the way it reads
//!   in degrees clockwise or null when slanted, whether a line ends after it), collected from
//!   hayro's `Device::draw_glyph_run` with each glyph's Unicode (ToUnicode, encoding, glyph names);
//!   the TSX feeds them to the messenger's own find / quote code (`pdf-region.ts`).
//! - `pdf_page_links` — `/Link` annotations as `{x, y, w, h, uri | page}`.
//! - `crop_pdf_region` — a rectangle of the page rendered to a PNG, for an annotation's crop.
//! - encryption: `open_pdf` answers `"password required"` for a file that wants a password and
//!   keeps its bytes; `unlock_pdf` retries with one (`"wrong password"` when it is not it).
//!
//! Not yet: vector drawing through hayro's `Device` onto a canvas, fonts for CJK text the file does
//! not embed, JPEG for a crop that does not fit in a megabyte as PNG (no encoder in the
//! dependencies), named destinations in a name tree deeper than one level of `/Kids`, and text
//! drawn by Type3 glyph procedures.

mod crop;
mod links;
mod mmap_file;
mod text;
#[cfg(test)]
pub(crate) mod tests;

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::rc::Rc;

/// Maximum pages of extracted text/link JSON retained per open PDF (LRU).
const MAX_CACHED_PDF_PAGES: usize = 12;
/// Maximum rendered page PNG files kept on disk per open PDF (LRU). Disk files add 0 bytes to
/// process `phys_footprint`; keeping 48 ensures pages still referenced by the JS viewer's cache
/// remain readable after `image_cache::clear_unused()` evicts decoded CGImages.
#[cfg(not(target_arch = "wasm32"))]
const MAX_RENDERED_PDF_FILES: usize = 48;

#[cfg(not(target_arch = "wasm32"))]
fn pdf_cache_root() -> std::path::PathBuf {
    #[cfg(target_os = "macos")]
    if let Some(home) = std::env::var_os("HOME") {
        return std::path::PathBuf::from(home).join("Library/Caches/com.real-bot.desktop");
    }
    #[cfg(target_os = "windows")]
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        return std::path::PathBuf::from(local).join("Deskfolk").join("cache");
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    if let Some(home) = std::env::var_os("HOME") {
        return std::path::PathBuf::from(home).join(".cache/deskfolk");
    }
    std::env::temp_dir()
}

#[cfg(not(target_arch = "wasm32"))]
fn pdf_process_cache_dir() -> &'static std::path::PathBuf {
    use std::sync::OnceLock;
    static DIR: OnceLock<std::path::PathBuf> = OnceLock::new();
    DIR.get_or_init(|| {
        let root = pdf_cache_root();
        // Best-effort cleanup of stale `pdf-<dead_pid>` dirs from previous crashed runs.
        if let Ok(entries) = std::fs::read_dir(&root) {
            let own_pid = std::process::id();
            for entry in entries.flatten() {
                let name = entry.file_name();
                let Some(s) = name.to_str() else { continue };
                let Some(pid_str) = s.strip_prefix("pdf-") else { continue };
                let Ok(pid) = pid_str.parse::<u32>() else { continue };
                if pid == own_pid {
                    continue;
                }
                #[cfg(unix)]
                let alive = unsafe { libc_kill(pid as i32, 0) == 0 };
                #[cfg(not(unix))]
                let alive = false;
                if !alive {
                    let _ = std::fs::remove_dir_all(entry.path());
                }
            }
        }
        let dir = root.join(format!("pdf-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        dir
    })
}

#[cfg(all(unix, not(target_arch = "wasm32")))]
unsafe extern "C" {
    #[link_name = "kill"]
    fn libc_kill(pid: i32, sig: i32) -> i32;
}

#[cfg(not(target_arch = "wasm32"))]
fn file_uri_from_path(path: &std::path::Path) -> String {
    let raw = path.to_string_lossy().replace('\\', "/");
    let mut encoded = String::with_capacity(raw.len() + 16);
    for (i, b) in raw.bytes().enumerate() {
        let is_drive_colon = i == 1 && b == b':' && raw.as_bytes()[0].is_ascii_alphabetic();
        if b.is_ascii_alphanumeric() || matches!(b, b'/' | b'-' | b'_' | b'.' | b'~') || is_drive_colon {
            encoded.push(b as char);
        } else {
            use std::fmt::Write as _;
            let _ = write!(&mut encoded, "%{b:02X}");
        }
    }
    if encoded.starts_with('/') { format!("file://{encoded}") } else { format!("file:///{encoded}") }
}

struct PageJsonCache {
    map: HashMap<usize, Rc<String>>,
    order: VecDeque<usize>,
}

impl PageJsonCache {
    fn new() -> Self {
        Self { map: HashMap::new(), order: VecDeque::new() }
    }

    fn get(&mut self, page: usize) -> Option<Rc<String>> {
        let hit = self.map.get(&page).cloned()?;
        if let Some(pos) = self.order.iter().position(|&p| p == page) {
            self.order.remove(pos);
        }
        self.order.push_back(page);
        Some(hit)
    }

    fn insert(&mut self, page: usize, value: Rc<String>) {
        if let Some(pos) = self.order.iter().position(|&p| p == page) {
            self.order.remove(pos);
        }
        self.map.insert(page, value);
        self.order.push_back(page);
        while self.order.len() > MAX_CACHED_PDF_PAGES {
            if let Some(evicted) = self.order.pop_front() {
                self.map.remove(&evicted);
            }
        }
    }
}
use std::sync::Arc;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use hayro::hayro_interpret::InterpreterSettings;
use hayro::hayro_syntax::Pdf;
use hayro::hayro_syntax::{DecryptionError, LoadPdfError};
use hayro::vello_cpu::color::palette::css::WHITE;
use hayro::{PixmapSettings, RenderCache, RenderSettings, render};
use nsh_core::platform::HttpRequest;
use nsh_core::prelude::*;
#[cfg(target_arch = "wasm32")]
use crate::blocking;

/// An open document and what has been read from it so far (per page, as JSON).
pub(crate) struct Doc {
    /// Shared with the blocking threads a page is drawn on (`render_pdf_page_async`).
    pub(crate) pdf: Arc<Pdf>,
    texts: RefCell<PageJsonCache>,
    links: RefCell<PageJsonCache>,
    #[cfg(not(target_arch = "wasm32"))]
    doc_uid: u64,
    #[cfg(not(target_arch = "wasm32"))]
    rendered_files: std::sync::Arc<std::sync::Mutex<VecDeque<std::path::PathBuf>>>,
}

#[cfg(not(target_arch = "wasm32"))]
impl Drop for Doc {
    fn drop(&mut self) {
        if let Ok(mut files) = self.rendered_files.lock() {
            while let Some(path) = files.pop_front() {
                let _ = std::fs::remove_file(path);
            }
        }
    }
}

use mmap_file::PdfBytes;

thread_local! {
    static PDFS: RefCell<HashMap<String, Rc<Doc>>> = RefCell::new(HashMap::new());
    /// Files that asked for a password: their bytes (Arc-shared so retry never copies), until `unlock_pdf` or `close_pdf`.
    static LOCKED: RefCell<HashMap<String, Arc<PdfBytes>>> = RefCell::new(HashMap::new());
}

/// The error text of a file that needs a password, which the TSX tells from "broken".
pub const PASSWORD_REQUIRED: &str = "password required";
/// The error text of a password that is not the file's.
pub const WRONG_PASSWORD: &str = "wrong password";

fn doc(id: &str) -> Result<Rc<Doc>, String> {
    PDFS.with_borrow(|pdfs| pdfs.get(id).cloned()).ok_or_else(|| "the PDF is not open".to_string())
}

/// What reading a file's bytes as a PDF came to: the document and its pages' sizes in points
/// (`[w0, h0, w1, h1, …]`), a file that wants a password (its bytes, kept for `unlock_pdf`), or why
/// it is not one. Made on any thread; `keep` files it on the engine's.
enum Parsed {
    Ready(Arc<Pdf>, Vec<f64>),
    Locked(Arc<PdfBytes>),
    Broken(String),
}

fn page_sizes(pdf: &Pdf) -> Vec<f64> {
    pdf.pages()
        .iter()
        .flat_map(|page| {
            let (w, h) = page.render_dimensions();
            [w as f64, h as f64]
        })
        .collect()
}

fn parse(data: Arc<PdfBytes>, password: &str) -> Parsed {
    // Share the buffer (heap or read-only `Mmap`) with `hayro` via `Arc::clone` instead of
    // copying up to tens of megabytes before knowing whether the document needs a password.
    match Pdf::new_with_password(Arc::clone(&data), password) {
        Ok(pdf) => {
            let sizes = page_sizes(&pdf);
            Parsed::Ready(Arc::new(pdf), sizes)
        }
        Err(LoadPdfError::Decryption(DecryptionError::PasswordProtected)) => Parsed::Locked(data),
        Err(e) => Parsed::Broken(format!("not a readable PDF: {e:?}")),
    }
}

/// Files `parsed` as `id`; its pages' sizes. `retry` says the password was typed by the reader,
/// so a refusal means a wrong one.
fn keep(id: String, parsed: Parsed, retry: bool) -> Result<Vec<f64>, String> {
    match parsed {
        Parsed::Ready(pdf, sizes) => {
            LOCKED.with_borrow_mut(|locked| locked.remove(&id));
            #[cfg(not(target_arch = "wasm32"))]
            let doc_uid = {
                use std::sync::atomic::{AtomicU64, Ordering};
                static NEXT_DOC: AtomicU64 = AtomicU64::new(1);
                NEXT_DOC.fetch_add(1, Ordering::Relaxed)
            };
            let doc = Doc {
                pdf,
                texts: RefCell::new(PageJsonCache::new()),
                links: RefCell::new(PageJsonCache::new()),
                #[cfg(not(target_arch = "wasm32"))]
                doc_uid,
                #[cfg(not(target_arch = "wasm32"))]
                rendered_files: std::sync::Arc::new(std::sync::Mutex::new(VecDeque::new())),
            };
            PDFS.with_borrow_mut(|pdfs| pdfs.insert(id, Rc::new(doc)));
            Ok(sizes)
        }
        Parsed::Locked(data) => {
            LOCKED.with_borrow_mut(|locked| locked.insert(id, data));
            Err(if retry { WRONG_PASSWORD } else { PASSWORD_REQUIRED }.to_string())
        }
        Parsed::Broken(why) => Err(why),
    }
}

/// Opens `data` with `password` as `id`, on this thread; its pages' sizes in points.
fn open(id: String, data: impl Into<PdfBytes>, password: &str, retry: bool) -> Result<Vec<f64>, String> {
    keep(id, parse(Arc::new(data.into()), password), retry)
}

fn open_arc(id: String, data: Arc<PdfBytes>, password: &str, retry: bool) -> Result<Vec<f64>, String> {
    keep(id, parse(data, password), retry)
}

/// Page `index` (from 0) of `pdf`, `width` pixels wide.
///
/// On desktop targets the PNG is written to a process-scoped temp cache and returned as a tiny
/// `file://` URI (preventing multi-megabyte base64 strings from entering QuickJS or doubling inside
/// NSH's image cache keys). On `wasm32` it falls back to a `data:image/png;base64,...` URI.
fn render_page(
    pdf: &Pdf,
    index: f64,
    width: f64,
    #[cfg(not(target_arch = "wasm32"))] doc_uid: u64,
    #[cfg(not(target_arch = "wasm32"))] rendered_files: &std::sync::Mutex<VecDeque<std::path::PathBuf>>,
) -> Result<String, String> {
    let page_idx = index as usize;
    let width_px = width.max(1.0).round() as u32;
    #[cfg(not(target_arch = "wasm32"))]
    {
        let dir = pdf_process_cache_dir();
        let path = dir.join(format!("d{doc_uid}-p{page_idx}-w{width_px}.png"));
        if path.exists() {
            if let Ok(mut queue) = rendered_files.lock() {
                if let Some(pos) = queue.iter().position(|p| p == &path) {
                    queue.remove(pos);
                }
                queue.push_back(path.clone());
            }
            return Ok(file_uri_from_path(&path));
        }
    }
    let pages = pdf.pages();
    let page = pages.get(page_idx).ok_or("no such page")?;
    let (page_width, _) = page.render_dimensions();
    let scale = (width as f32 / page_width).clamp(0.1, 8.0);
    let pixmap = render(
        page,
        &RenderCache::new(),
        &InterpreterSettings::default(),
        &RenderSettings::default(),
        &PixmapSettings { x_scale: scale, y_scale: scale, bg_color: WHITE },
    );
    let png = pixmap.into_png().map_err(|e| format!("cannot encode the page: {e:?}"))?;
    #[cfg(not(target_arch = "wasm32"))]
    {
        let dir = pdf_process_cache_dir();
        let path = dir.join(format!("d{doc_uid}-p{page_idx}-w{width_px}.png"));
        if std::fs::create_dir_all(dir).is_ok() && std::fs::write(&path, &png).is_ok() {
            if let Ok(mut queue) = rendered_files.lock() {
                if let Some(pos) = queue.iter().position(|p| p == &path) {
                    queue.remove(pos);
                }
                queue.push_back(path.clone());
                while queue.len() > MAX_RENDERED_PDF_FILES {
                    if let Some(old) = queue.pop_front() {
                        let _ = std::fs::remove_file(old);
                    }
                }
            }
            return Ok(file_uri_from_path(&path));
        }
    }
    Ok(format!("data:image/png;base64,{}", B64.encode(png)))
}

/// Documents the app previews.
#[module]
pub struct Documents;

#[module]
impl Documents {
    /// Fetches `url` (the runtime's file endpoint) with `token` and opens it as PDF `id`; resolves
    /// with its pages' sizes in points, `[width0, height0, width1, height1, …]`. A file that needs a
    /// password rejects with `"password required"` (and stays held for `unlock_pdf`).
    pub async fn open_pdf(id: String, url: String, token: String) -> Result<Vec<f64>, String> {
        let response = fetch(HttpRequest::get(url).header("Authorization", format!("Bearer {token}"))).await?;
        if !response.ok() {
            return Err(format!("the runtime answered {}", response.status()));
        }
        // Read on a blocking thread: a large file's cross-reference table holds the engine otherwise.
        let body = Arc::new(PdfBytes::Heap(response.body));
        let parsed = blocking(move || parse(body, "")).await.map_err(|e| e.to_string())?;
        keep(id, parsed, false)
    }

    /// Reads a local PDF directly from `path` on a blocking thread, bypassing the daemon's HTTP
    /// server. Immutable files (`inbox/` attachments and read-only files) are backed by read-only
    /// `mmap` (OS Page Cache), and multiple panes/windows viewing the same file share one parsed
    /// `Arc<Pdf>` via a process-wide `Weak<Pdf>` cache.
    pub async fn open_pdf_path(id: String, path: String) -> Result<Vec<f64>, String> {
        #[cfg(target_arch = "wasm32")]
        {
            let _ = (id, path);
            Err("local file reading is not available on the web".to_string())
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            let parsed = blocking(move || {
                let p = std::path::Path::new(&path);
                let meta = std::fs::metadata(p).map_err(|e| format!("cannot stat local PDF: {e}"))?;
                let key = mmap_file::file_key(p, &meta);
                if let Some(shared) = mmap_file::lookup_shared(&key) {
                    let sizes = page_sizes(&shared);
                    return Ok::<Parsed, String>(Parsed::Ready(shared, sizes));
                }
                let (bytes, key) = mmap_file::read_local_pdf(p)?;
                let parsed = parse(bytes, "");
                if let Parsed::Ready(ref pdf, _) = parsed {
                    mmap_file::store_shared(key, pdf);
                }
                Ok(parsed)
            })
            .await
            .map_err(|e| e.to_string())??;
            keep(id, parsed, false)
        }
    }

    /// The same for a file whose bytes the caller has (base64), optionally with a password.
    pub fn open_pdf_bytes(id: String, base64: String, password: String) -> Result<Vec<f64>, String> {
        let data = B64.decode(base64.trim()).map_err(|e| format!("not a readable PDF: {e}"))?;
        open(id, data, &password, !password.is_empty())
    }

    /// Opens the file `id` that asked for a password with `password`: the pages' sizes as `open_pdf`,
    /// or `"wrong password"` (the file stays held for another try).
    pub fn unlock_pdf(id: String, password: String) -> Result<Vec<f64>, String> {
        let data = LOCKED.with_borrow(|locked| locked.get(&id).cloned()).ok_or("the PDF is not waiting for a password")?;
        open_arc(id, data, &password, true)
    }

    /// Page `index` (from 0) of PDF `id`, `width` pixels wide, as a `file://` URI on desktop (or PNG data URL on web).
    pub fn render_pdf_page(id: String, index: f64, width: f64) -> Result<String, String> {
        let d = doc(&id)?;
        #[cfg(not(target_arch = "wasm32"))]
        {
            render_page(&d.pdf, index, width, d.doc_uid, &d.rendered_files)
        }
        #[cfg(target_arch = "wasm32")]
        {
            render_page(&d.pdf, index, width)
        }
    }

    /// The same, drawn on a blocking thread: a page of a scanned file takes 100 ms or more, which
    /// held the engine on every page scrolled into view.
    pub async fn render_pdf_page_async(id: String, index: f64, width: f64) -> Result<String, String> {
        let d = doc(&id)?;
        let pdf = d.pdf.clone();
        #[cfg(not(target_arch = "wasm32"))]
        let doc_uid = d.doc_uid;
        #[cfg(not(target_arch = "wasm32"))]
        let rendered_files = d.rendered_files.clone();
        blocking(move || {
            #[cfg(not(target_arch = "wasm32"))]
            {
                render_page(&pdf, index, width, doc_uid, &rendered_files)
            }
            #[cfg(target_arch = "wasm32")]
            {
                render_page(&pdf, index, width)
            }
        })
        .await
        .map_err(|e| e.to_string())?
    }

    /// The text of page `index` (from 0) as JSON: `[{"s": text, "x", "y", "w", "h": box normalised
    /// to the page, "a": 0 | 90 | 180 | 270 | null, "e": a line ends after it}]`, in the order the
    /// file draws it.
    pub fn pdf_page_text(id: String, index: f64) -> Result<String, String> {
        let doc = doc(&id)?;
        let index = index as usize;
        if let Some(found) = doc.texts.borrow_mut().get(index) {
            return Ok(found.as_str().to_string());
        }
        let json = Rc::new(text::page_text_json(&doc, index)?);
        doc.texts.borrow_mut().insert(index, json.clone());
        Ok(json.as_str().to_string())
    }

    /// The links on page `index` (from 0) as JSON: `[{"x", "y", "w", "h": box normalised to the
    /// page, "uri": string | "page": 1-based number}]`.
    pub fn pdf_page_links(id: String, index: f64) -> Result<String, String> {
        let doc = doc(&id)?;
        let index = index as usize;
        if let Some(found) = doc.links.borrow_mut().get(index) {
            return Ok(found.as_str().to_string());
        }
        let json = Rc::new(links::page_links_json(&doc, index)?);
        doc.links.borrow_mut().insert(index, json.clone());
        Ok(json.as_str().to_string())
    }

    /// A rectangle of page `index` as a base64 PNG. The page is taken as `natural_width` pixels wide
    /// (the crop is cut from the page at twice its 100% size); `sx, sy, sw, sh` is the rectangle in
    /// those pixels and `out_width` × `out_height` the picture's size.
    #[allow(clippy::too_many_arguments)]
    pub fn crop_pdf_region(
        id: String,
        index: f64,
        natural_width: f64,
        sx: f64,
        sy: f64,
        sw: f64,
        sh: f64,
        out_width: f64,
        out_height: f64,
    ) -> Result<String, String> {
        let doc = doc(&id)?;
        crop::crop_png(&doc, index as usize, natural_width, [sx, sy, sw, sh], [out_width, out_height]).map(|png| B64.encode(png))
    }

    /// Forgets PDF `id`.
    pub fn close_pdf(id: String) {
        PDFS.with_borrow_mut(|pdfs| pdfs.remove(&id));
        LOCKED.with_borrow_mut(|locked| locked.remove(&id));
    }
}
