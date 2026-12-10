//! Process-wide caps and cleanup for NSH's image caches.
//!
//! `nsh-core` defaults its decoded image budget (`CGImage` + Core Animation display copy on macOS)
//! to `min(RAM / 16, 256 MiB)` and its L3 encoded-bytes cache to `32 MiB`. On a desktop machine
//! with 32–64 GB of RAM that lets scrolled-away screenshots, attachments and PDF pages accumulate
//! to ~230 MiB of `CoreAnimation` + `CG Raster Data` (plus three copies of any `data:` URI key)
//! before eviction ever starts.
//!
//! Capping the decoded budget to 32 MiB (and L3 encoded bytes to 8 MiB) keeps recently visible
//! thumbnails warm while evicting scrolled-away large images promptly. Any single image larger
//! than the budget still renders normally while leased (e.g. an open lightbox) and is evicted as
//! soon as its last lease drops.

/// Maximum bytes of decoded images (`CGImage` + Core Animation backing store on macOS) kept in
/// memory once no view leases them.
pub const DECODED_IMAGE_BUDGET_BYTES: usize = 8 << 20;

/// Maximum bytes of encoded image payloads kept in NSH's L3 memory cache.
pub const ENCODED_IMAGE_CACHE_BYTES: usize = 2 << 20;

/// Applies Deskfolk's image cache budgets once at startup.
pub fn configure() {
    nsh_core::image::budget().set_limit(DECODED_IMAGE_BUDGET_BYTES);
    nsh_core::image::loader::loader().set_encoded_limit(ENCODED_IMAGE_CACHE_BYTES);
}

/// Drops every decoded image not currently leased by a mounted view.
pub fn clear_unused() {
    nsh_core::image::budget().clear();
}

/// Clears unused decoded images whenever macOS reports memory pressure (warning or critical).
#[cfg(target_os = "macos")]
pub fn watch_memory_pressure() {
    use std::cell::OnceCell;
    use std::ffi::c_void;

    use dispatch2::{
        DispatchObject, DispatchRetained, DispatchSource, _dispatch_source_type_memorypressure,
        dispatch_source_memorypressure_flags_t as Pressure,
    };

    thread_local! {
        static SOURCE: OnceCell<DispatchRetained<DispatchSource>> = const { OnceCell::new() };
    }

    extern "C" fn on_pressure(_context: *mut c_void) {
        let before = nsh_core::image::budget().used();
        clear_unused();
        crate::collect_heap();
        let after = nsh_core::image::budget().used();
        if before > after {
            log::info!("memory pressure: cleared unused image cache ({} -> {} bytes)", before, after);
        }
    }

    SOURCE.with(|cell| {
        cell.get_or_init(|| {
            let mask = (Pressure::DISPATCH_MEMORYPRESSURE_WARN.0 | Pressure::DISPATCH_MEMORYPRESSURE_CRITICAL.0) as usize;
            // SAFETY: `_dispatch_source_type_memorypressure` is libdispatch's static source type;
            // `None` targets the default-priority global queue; `on_pressure` is a plain C fn
            // with no captured state.
            let source = unsafe {
                DispatchSource::new((&raw const _dispatch_source_type_memorypressure).cast_mut(), 0, mask, None)
            };
            source.set_event_handler_f(on_pressure);
            source.activate();
            source
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use nsh_core::image::{Budget, MemoryCache};

    #[test]
    fn configure_caps_process_decoded_image_budget() {
        configure();
        assert_eq!(nsh_core::image::budget().limit(), DECODED_IMAGE_BUDGET_BYTES);
    }

    #[test]
    fn budget_evicts_unused_entries_past_cap_and_drops_oversized_on_release() {
        let budget = Budget::new(DECODED_IMAGE_BUDGET_BYTES);
        let cache = MemoryCache::new(&budget);

        // Unleased entries past the 8 MiB cap evict oldest-first.
        drop(cache.insert("old", 1u8, 6 << 20));
        drop(cache.insert("recent", 2u8, 6 << 20));
        assert!(!cache.contains(&"old"));
        assert!(cache.contains(&"recent"));
        assert_eq!(budget.used(), 6 << 20);

        // An entry larger than the whole budget stays while leased, then evicts immediately on drop.
        let lease = cache.insert("lightbox", 3u8, 12 << 20);
        assert!(cache.contains(&"lightbox"));
        assert!(!cache.contains(&"recent"));
        drop(lease);
        assert!(!cache.contains(&"lightbox"));
        assert_eq!(budget.used(), 0);
    }

    #[test]
    fn clear_drops_unused_entries_and_keeps_leased_ones() {
        let budget = Budget::new(DECODED_IMAGE_BUDGET_BYTES);
        let cache = MemoryCache::new(&budget);

        let kept = cache.insert("shown", 1u8, 4 << 20);
        drop(cache.insert("scrolled", 2u8, 8 << 20));
        budget.clear();

        assert!(cache.contains(&"shown"));
        assert!(!cache.contains(&"scrolled"));
        assert_eq!(budget.used(), 4 << 20);
        drop(kept);
    }
}
