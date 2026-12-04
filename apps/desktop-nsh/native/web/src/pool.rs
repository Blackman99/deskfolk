//! Shared `WKProcessPool`, PSON process pre-warmer, native preconnect, and early preload.
//!
//! Three layers eliminate every millisecond of non-network overhead so opening a page matches
//! Chrome's already-running browser process:
//! 1. `WKProcessPool._warmInitialProcess` (Safari's own API) keeps a pre-spawned `WebContent` XPC
//!    process ready for every cross-origin navigation (cuts provisional start from ~170ms to ~20ms).
//! 2. `WKProcessPool._preconnectToServer:` warms DNS + TCP + TLS + HTTP/2/3 inside WebKit's
//!    `Networking` process on link hover or omnibox typing — saving 250–1500ms before click.
//! 3. `start_preload(url)` starts `loadRequest:` on a ready `WKWebView` the instant a link is
//!    clicked (in parallel with JS workbench layout & mounting), so `<NativeWeb>` claims an
//!    already-in-flight navigation when it mounts.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::time::{Duration, Instant};

use dispatch2::{DispatchQueue, DispatchTime};
use objc2::rc::{Allocated, Retained};
use objc2::runtime::{AnyClass, AnyObject, Bool};
use objc2::{MainThreadMarker, msg_send, sel};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString, NSURL};

use crate::config::{build_configuration, configure_url_cache, load_webkit, tune_web_view, wk_class};

pub struct SpareWebView {
    pub config: Retained<AnyObject>,
    pub web: Retained<AnyObject>,
}

pub struct PreloadedWebView {
    pub url: String,
    pub config: Retained<AnyObject>,
    pub web: Retained<AnyObject>,
    pub started_at: Instant,
}

/// How long an origin stays deduplicated in the preconnect cache.
const PRECONNECT_TTL: Duration = Duration::from_secs(25);
/// Maximum age of an unclaimed speculative preload before it is discarded.
const PRELOAD_TTL: Duration = Duration::from_secs(4);

thread_local! {
    static SHARED_POOL: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
    static SPARE: RefCell<Option<SpareWebView>> = const { RefCell::new(None) };
    static PRELOADED: RefCell<Option<PreloadedWebView>> = const { RefCell::new(None) };
    static PRECONNECTED: RefCell<HashMap<String, Instant>> = RefCell::new(HashMap::new());
    static WARM_SCHEDULED: Cell<bool> = const { Cell::new(false) };
    static REPLENISH_SCHEDULED: Cell<bool> = const { Cell::new(false) };
}

fn shared_pool() -> Option<Retained<AnyObject>> {
    SHARED_POOL.with(|slot| {
        if let Some(existing) = slot.borrow().as_ref() {
            return Some(existing.clone());
        }
        let cls = wk_class(c"WKProcessPool")?;
        let pool: Retained<AnyObject> = unsafe { msg_send![cls, new] };
        *slot.borrow_mut() = Some(pool.clone());
        Some(pool)
    })
}

/// Asks WebKit to pre-spawn a ready `WebContent` XPC process for the next cross-origin navigation.
/// Without this, WebKit's Process-Swap-on-Navigation (PSON) cold-boots a new XPC process (~170ms)
/// on every new origin.
pub fn warm_initial_process() {
    let Some(pool) = shared_pool() else { return };
    unsafe {
        let can_warm: Bool = msg_send![&pool, respondsToSelector: sel!(_warmInitialProcess)];
        if can_warm.as_bool() {
            let _: () = msg_send![&pool, _warmInitialProcess];
        }
    }
}

/// Ensures WebKit is loaded, URL cache configured, and the shared process pool + spare view are
/// warmed once on first web interaction (link hover, preload, or web tab mount).
fn ensure_warmed(schedule_spare: bool) -> bool {
    if !load_webkit() {
        return false;
    }
    if !WARM_SCHEDULED.with(|f| f.replace(true)) {
        configure_url_cache();
        let _ = shared_pool();
        warm_initial_process();
        if schedule_spare {
            let when = DispatchTime::NOW.time(50_000_000);
            let _ = DispatchQueue::main().after(when, || {
                if MainThreadMarker::new().is_some() {
                    make_spare();
                }
            });
        }
    }
    true
}

/// Warms DNS + TCP + TLS + HTTP/2·HTTP/3 to `url`'s origin inside WebKit's `Networking` process
/// (deduplicated per origin for 25 s). Safe to call on link hover or omnibox typing.
pub fn preconnect(url_str: &str) {
    let Some(origin) = extract_origin(url_str) else { return };
    if !ensure_warmed(true) {
        return;
    }
    let now = Instant::now();
    let should_send = PRECONNECTED.with(|map| {
        let mut m = map.borrow_mut();
        if m.len() > 128 {
            m.retain(|_, ts| now.duration_since(*ts) < PRECONNECT_TTL);
        }
        if let Some(&ts) = m.get(&origin) {
            if now.duration_since(ts) < PRECONNECT_TTL {
                return false;
            }
        }
        m.insert(origin.clone(), now);
        true
    });
    if !should_send {
        return;
    }
    let Some(pool) = shared_pool() else { return };
    let Some(nsurl) = NSURL::URLWithString(&NSString::from_str(&origin)) else { return };
    unsafe {
        let can_pre: Bool = msg_send![&pool, respondsToSelector: sel!(_preconnectToServer:)];
        if can_pre.as_bool() {
            let _: () = msg_send![&pool, _preconnectToServer: &*nsurl];
        }
    }
}

/// Immediately begins loading `url_str` in a pre-warmed `WKWebView` BEFORE JS finishes opening the
/// workbench tab, so `<NativeWeb>` claims an already-in-flight navigation when it mounts.
pub fn start_preload(url_str: &str) {
    let trimmed = url_str.trim();
    if trimmed.is_empty() || extract_origin(trimmed).is_none() {
        return;
    }
    if !ensure_warmed(false) {
        return;
    }
    // Avoid duplicating an identical in-flight preload.
    let already_loading = PRELOADED.with(|slot| {
        slot.borrow()
            .as_ref()
            .is_some_and(|p| p.url == trimmed && p.started_at.elapsed() < PRELOAD_TTL)
    });
    if already_loading {
        return;
    }
    let Some(nsurl) = NSURL::URLWithString(&NSString::from_str(trimmed)) else { return };
    let Some(req_cls) = AnyClass::get(c"NSURLRequest") else { return };
    let Some(built) = take_spare_or_build(false) else { return };
    unsafe {
        let req: Retained<AnyObject> = msg_send![req_cls, requestWithURL: &*nsurl];
        let _: Option<Retained<AnyObject>> = msg_send![&built.web, loadRequest: &*req];
    }
    // Drop any previous unclaimed preload cleanly.
    PRELOADED.with(|slot| {
        if let Some(old) = slot.borrow_mut().replace(PreloadedWebView {
            url: trimmed.to_owned(),
            config: built.config,
            web: built.web,
            started_at: Instant::now(),
        }) {
            unsafe {
                let _: () = msg_send![&old.web, stopLoading];
            }
        }
    });
    // Expire unclaimed preload (e.g., if an existing tab was focused instead of opening a new one).
    let expected = trimmed.to_owned();
    let when = DispatchTime::NOW.time(PRELOAD_TTL.as_nanos() as i64);
    let _ = DispatchQueue::main().after(when, move || {
        if MainThreadMarker::new().is_some() {
            PRELOADED.with(|slot| {
                let expired = slot
                    .borrow()
                    .as_ref()
                    .is_some_and(|p| p.url == expected && p.started_at.elapsed() >= PRELOAD_TTL);
                if expired {
                    if let Some(old) = slot.borrow_mut().take() {
                        unsafe {
                            let _: () = msg_send![&old.web, stopLoading];
                        }
                    }
                }
            });
        }
    });
}

/// Schedules a one-time background warm-up 500 ms after app launch so window first-paint is never
/// delayed, while WebKit's XPC processes (`Networking`, `WebContent`, `GPU`) are fully warm before
/// the user clicks their first link.
pub fn schedule_warm_up(_mtm: MainThreadMarker) {
    if WARM_SCHEDULED.with(|f| f.replace(true)) {
        return;
    }
    let when = DispatchTime::NOW.time(500_000_000);
    let _ = DispatchQueue::main().after(when, || {
        if MainThreadMarker::new().is_some() {
            warm_step_framework();
        }
    });
}

fn warm_step_framework() {
    if !load_webkit() {
        return;
    }
    configure_url_cache();
    let _ = shared_pool();
    warm_initial_process();
    // Spread spare view creation to the next idle tick so no single main-thread slice spikes.
    let when = DispatchTime::NOW.time(50_000_000);
    let _ = DispatchQueue::main().after(when, || {
        if MainThreadMarker::new().is_some() {
            make_spare();
        }
    });
}

fn make_spare() {
    if SPARE.with(|s| s.borrow().is_some()) {
        return;
    }
    warm_initial_process();
    let Some(built) = build_fresh(false) else {
        return;
    };
    // Loading an empty document boots the Networking + GPU XPC processes with zero network traffic.
    let html = NSString::from_str("<!doctype html><html><head></head><body></body></html>");
    unsafe {
        let _: Option<Retained<AnyObject>> = msg_send![
            &built.web,
            loadHTMLString: &*html,
            baseURL: std::ptr::null::<AnyObject>()
        ];
    }
    SPARE.with(|s| *s.borrow_mut() = Some(built));
    log::info!("deskfolk.web: pre-warmed spare WKWebView ready");
}

fn schedule_replenish() {
    if REPLENISH_SCHEDULED.with(|f| f.replace(true)) {
        return;
    }
    // Immediately pre-warm the next WebContent process (async XPC), then build the spare view
    // after the current page's first paint finishes so spare allocation never competes with load.
    warm_initial_process();
    let when = DispatchTime::NOW.time(1_500_000_000);
    let _ = DispatchQueue::main().after(when, || {
        REPLENISH_SCHEDULED.with(|f| f.set(false));
        if MainThreadMarker::new().is_some() {
            make_spare();
        }
    });
}

/// Builds a fresh `WKWebView` backed by the shared `WKProcessPool` and Chrome-tuned configuration.
pub fn build_fresh(dark: bool) -> Option<SpareWebView> {
    let pool = shared_pool();
    let config = build_configuration(pool.as_deref())?;
    let cls = wk_class(c"WKWebView")?;
    let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(800.0, 600.0));
    let web: Retained<AnyObject> = unsafe {
        let alloc: Allocated<AnyObject> = msg_send![cls, alloc];
        msg_send![alloc, initWithFrame: frame, configuration: &*config]
    };
    tune_web_view(&web, dark);
    Some(SpareWebView { config, web })
}

fn take_spare_or_build(dark: bool) -> Option<SpareWebView> {
    if let Some(spare) = SPARE.with(|s| s.borrow_mut().take()) {
        crate::config::apply_theme(&spare.web, dark);
        schedule_replenish();
        return Some(spare);
    }
    schedule_replenish();
    build_fresh(dark)
}

/// Claims a fresh in-flight preloaded `WKWebView` (from `start_preload`) if one is waiting, or
/// falls back to the pre-warmed spare `WKWebView`.
pub fn take_or_build(dark: bool) -> Option<(SpareWebView, Option<String>)> {
    if !ensure_warmed(false) {
        return None;
    }
    let preloaded = PRELOADED.with(|slot| {
        let valid = slot
            .borrow()
            .as_ref()
            .is_some_and(|p| p.started_at.elapsed() < PRELOAD_TTL);
        if valid { slot.borrow_mut().take() } else { None }
    });
    if let Some(p) = preloaded {
        crate::config::apply_theme(&p.web, dark);
        return Some((
            SpareWebView {
                config: p.config,
                web: p.web,
            },
            Some(p.url),
        ));
    }
    take_spare_or_build(dark).map(|s| (s, None))
}

/// Extracts `scheme://host[:port]` from an `http://` or `https://` URL for preconnect dedup.
pub fn extract_origin(url: &str) -> Option<String> {
    let trimmed = url.trim();
    let scheme_end = if trimmed.len() >= 8 && trimmed[..8].eq_ignore_ascii_case("https://") {
        8
    } else if trimmed.len() >= 7 && trimmed[..7].eq_ignore_ascii_case("http://") {
        7
    } else {
        return None;
    };
    let rest = &trimmed[scheme_end..];
    let host_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    if host_end == 0 {
        return None;
    }
    let scheme = trimmed[..scheme_end].to_ascii_lowercase();
    let authority = &rest[..host_end];
    Some(format!("{scheme}{authority}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_origin_parses_http_and_rejects_others() {
        assert_eq!(extract_origin("https://github.com/org/repo?a=1"), Some("https://github.com".into()));
        assert_eq!(extract_origin("HTTP://localhost:3000/app"), Some("http://localhost:3000".into()));
        assert_eq!(extract_origin("mailto:a@b.com"), None);
        assert_eq!(extract_origin("about:blank"), None);
    }
}
