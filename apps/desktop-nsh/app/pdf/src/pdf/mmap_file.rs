//! Read-only `mmap` backing and process-wide `Weak<Pdf>` sharing for local PDFs.
//!
//! - Immutable files (read-only files and write-once `inbox/` attachments) are mapped read-only
//!   with `memmap2::Mmap`, so their bytes live in the OS File Page Cache (clean, kernel-reclaimable
//!   pages shared across processes and windows) rather than private dirty heap memory.
//! - Mutable workspace files continue to use `std::fs::read` so an external process truncating a
//!   file in `work/` can never trigger `SIGBUS`.
//! - A process-wide `Weak<Pdf>` cache keyed by `(canonical_path, len, modified_nanos)` lets
//!   multiple panes or windows viewing the same PDF share one parsed `Arc<Pdf>` instance.

use std::sync::Arc;

#[cfg(not(target_arch = "wasm32"))]
use std::collections::HashMap;
#[cfg(not(target_arch = "wasm32"))]
use std::fs::{File, Metadata};
#[cfg(not(target_arch = "wasm32"))]
use std::io::Read;
#[cfg(not(target_arch = "wasm32"))]
use std::path::{Component, Path, PathBuf};
#[cfg(not(target_arch = "wasm32"))]
use std::sync::{Mutex, OnceLock, Weak};
#[cfg(not(target_arch = "wasm32"))]
use std::time::UNIX_EPOCH;

#[cfg(not(target_arch = "wasm32"))]
use hayro::hayro_syntax::Pdf;

/// Backing bytes handed to `hayro::hayro_syntax::Pdf` as `Arc<PdfBytes>`.
pub enum PdfBytes {
    Heap(Vec<u8>),
    #[cfg(not(target_arch = "wasm32"))]
    Mapped(memmap2::Mmap),
}

impl AsRef<[u8]> for PdfBytes {
    fn as_ref(&self) -> &[u8] {
        match self {
            PdfBytes::Heap(v) => v.as_slice(),
            #[cfg(not(target_arch = "wasm32"))]
            PdfBytes::Mapped(m) => m.as_ref(),
        }
    }
}

impl From<Vec<u8>> for PdfBytes {
    fn from(v: Vec<u8>) -> Self {
        PdfBytes::Heap(v)
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct FileKey {
    path: PathBuf,
    len: u64,
    modified_nanos: u128,
}

#[cfg(not(target_arch = "wasm32"))]
fn shared_pdfs() -> &'static Mutex<HashMap<FileKey, Weak<Pdf>>> {
    static SHARED: OnceLock<Mutex<HashMap<FileKey, Weak<Pdf>>>> = OnceLock::new();
    SHARED.get_or_init(|| Mutex::new(HashMap::new()))
}

#[cfg(not(target_arch = "wasm32"))]
pub fn file_key(path: &Path, meta: &Metadata) -> FileKey {
    let canonical = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let modified_nanos = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    FileKey {
        path: canonical,
        len: meta.len(),
        modified_nanos,
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub fn lookup_shared(key: &FileKey) -> Option<Arc<Pdf>> {
    let mut map = shared_pdfs().lock().unwrap_or_else(|e| e.into_inner());
    match map.get(key).and_then(Weak::upgrade) {
        Some(pdf) => Some(pdf),
        None => {
            map.remove(key);
            None
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub fn store_shared(key: FileKey, pdf: &Arc<Pdf>) {
    let mut map = shared_pdfs().lock().unwrap_or_else(|e| e.into_inner());
    if map.len() > 64 {
        map.retain(|_, weak| weak.strong_count() > 0);
    }
    map.insert(key, Arc::downgrade(pdf));
}

/// True when `path` is safe to map read-only without `SIGBUS` risk from in-place truncation:
/// read-only files and Deskfolk's write-once `inbox/` attachments.
#[cfg(not(target_arch = "wasm32"))]
pub fn is_immutable_file(path: &Path, meta: &Metadata) -> bool {
    if meta.permissions().readonly() {
        return true;
    }
    path.components().any(|c| matches!(c, Component::Normal(name) if name == "inbox"))
}

/// Opens `path`, returning `(bytes, key)` where immutable non-empty files use read-only `mmap`
/// (sharing OS Page Cache) and mutable files fall back to heap read.
#[cfg(not(target_arch = "wasm32"))]
pub fn read_local_pdf(path: &Path) -> Result<(Arc<PdfBytes>, FileKey), String> {
    let mut file = File::open(path).map_err(|e| format!("cannot read local PDF: {e}"))?;
    let meta = file.metadata().map_err(|e| format!("cannot stat local PDF: {e}"))?;
    let key = file_key(path, &meta);
    if meta.len() > 0 && is_immutable_file(path, &meta) {
        // SAFETY: only used for read-only or write-once `inbox/` files that are never truncated in
        // place; the mapping is read-only and remains alive inside `Arc<PdfBytes>` for as long as
        // `hayro::Pdf` holds it.
        if let Ok(mmap) = unsafe { memmap2::Mmap::map(&file) } {
            return Ok((Arc::new(PdfBytes::Mapped(mmap)), key));
        }
    }
    let mut buf = Vec::with_capacity(meta.len().min(64 * 1024 * 1024) as usize);
    file.read_to_end(&mut buf).map_err(|e| format!("cannot read local PDF: {e}"))?;
    Ok((Arc::new(PdfBytes::Heap(buf)), key))
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("deskfolk-pdf-mmap-{tag}-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn inbox_and_readonly_files_use_mmap_while_mutable_files_use_heap() {
        let root = temp_dir("modes");
        let inbox = root.join("inbox");
        fs::create_dir_all(&inbox).unwrap();
        let att = inbox.join("doc.pdf");
        fs::write(&att, b"%PDF-1.4\nhello").unwrap();

        let (att_bytes, _) = read_local_pdf(&att).unwrap();
        assert!(matches!(*att_bytes, PdfBytes::Mapped(_)));
        assert_eq!(att_bytes.as_ref().as_ref(), b"%PDF-1.4\nhello");

        let work = root.join("work.pdf");
        fs::write(&work, b"%PDF-1.4\nmutable").unwrap();
        let (work_bytes, _) = read_local_pdf(&work).unwrap();
        assert!(matches!(*work_bytes, PdfBytes::Heap(_)));

        // Marking a regular file read-only opts it into read-only mmap too.
        let mut perms = fs::metadata(&work).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&work, perms).unwrap();
        let (ro_bytes, _) = read_local_pdf(&work).unwrap();
        assert!(matches!(*ro_bytes, PdfBytes::Mapped(_)));

        drop(att_bytes);
        drop(ro_bytes);
        let mut rw = fs::metadata(&work).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        rw.set_readonly(false);
        fs::set_permissions(&work, rw).unwrap();
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn shared_weak_cache_reuses_pdf_and_releases_when_dropped() {
        let key = FileKey {
            path: PathBuf::from("/tmp/nonexistent-shared-pdf-test.pdf"),
            len: 123,
            modified_nanos: 456,
        };
        assert!(lookup_shared(&key).is_none());
        let pdf = Arc::new(
            Pdf::new_with_password(
                Arc::new(PdfBytes::Heap(crate::pdf::tests::minimal_pdf())),
                "",
            )
            .expect("valid pdf"),
        );
        store_shared(key.clone(), &pdf);
        let hit = lookup_shared(&key).expect("shared hit");
        assert!(Arc::ptr_eq(&pdf, &hit));
        drop(hit);
        drop(pdf);
        assert!(lookup_shared(&key).is_none());
    }
}
