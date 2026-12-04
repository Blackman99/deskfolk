//! Shared `WKProcessPool` and pre-warmed spare `WKWebView` pool.
//!
//! Cold-starting WebKit's XPC trio (`WebContent`, `Networking`, `GPU`) on the first link click adds
//! ~400–800 ms of dead air. Warming one spare `WKWebView` with an empty HTML document shortly after
//! app launch boots those XPC processes off the critical path so the very first web tab starts its
//! network request immediately on frame 0 — matching Chrome's already-running browser process.

use std::cell::{Cell, RefCell};

use dispatch2::{DispatchQueue, DispatchTime};
use objc2::rc::{Allocated, Retained};
use objc2::runtime::AnyObject;
use objc2::{MainThreadMarker, msg_send};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};

use crate::config::{build_configuration, load_webkit, tune_web_view, wk_class};

pub struct SpareWebView {
    pub config: Retained<AnyObject>,
    pub web: Retained<AnyObject>,
}

thread_local! {
    static SHARED_POOL: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
    static SPARE: RefCell<Option<SpareWebView>> = const { RefCell::new(None) };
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

/// Schedules a one-time background warm-up 600 ms after app launch so window first-paint is never
/// delayed, while WebKit's XPC processes are fully warm before the user clicks their first link.
pub fn schedule_warm_up(_mtm: MainThreadMarker) {
    if WARM_SCHEDULED.with(|f| f.replace(true)) {
        return;
    }
    let when = DispatchTime::NOW.time(600_000_000);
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
    let _ = shared_pool();
    // Spread creation across two idle ticks so no single main-thread slice exceeds a few ms.
    let when = DispatchTime::NOW.time(60_000_000);
    let _ = DispatchQueue::main().after(when, || {
        if MainThreadMarker::new().is_some() {
            make_spare(true);
        }
    });
}

fn make_spare(preboot_xpc: bool) {
    if SPARE.with(|s| s.borrow().is_some()) {
        return;
    }
    let Some(built) = build_fresh(false) else {
        return;
    };
    if preboot_xpc {
        // Loading a tiny empty HTML document boots WebKit.WebContent, WebKit.Networking, and
        // WebKit.GPU XPC processes with zero network traffic so the first real URL starts instantly.
        let html = NSString::from_str("<!doctype html><html><head></head><body></body></html>");
        unsafe {
            let _: Option<Retained<AnyObject>> = msg_send![
                &built.web,
                loadHTMLString: &*html,
                baseURL: std::ptr::null::<AnyObject>()
            ];
        }
    }
    SPARE.with(|s| *s.borrow_mut() = Some(built));
    log::info!("deskfolk.web: pre-warmed spare WKWebView ready");
}

fn schedule_replenish() {
    if REPLENISH_SCHEDULED.with(|f| f.replace(true)) {
        return;
    }
    let when = DispatchTime::NOW.time(400_000_000);
    let _ = DispatchQueue::main().after(when, || {
        REPLENISH_SCHEDULED.with(|f| f.set(false));
        if MainThreadMarker::new().is_some() {
            make_spare(false);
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

/// Takes the pre-warmed spare `WKWebView` if one is ready (and schedules a replacement in the
/// background), or synchronously builds a fresh one with zero frame delay.
pub fn take_or_build(dark: bool) -> Option<SpareWebView> {
    if let Some(spare) = SPARE.with(|s| s.borrow_mut().take()) {
        crate::config::apply_theme(&spare.web, dark);
        schedule_replenish();
        return Some(spare);
    }
    schedule_replenish();
    build_fresh(dark)
}
