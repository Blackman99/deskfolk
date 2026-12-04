//! `deskfolk.web`: a fast, Chrome-caliber macOS `WKWebView` native component.
//!
//! Eliminates NSH's multi-frame deferred WebView creation and cold XPC startup by pre-warming
//! WebKit's process pool and a spare `WKWebView` after launch, uses real `NSView.setHidden` to
//! suspend background tabs, and provides KVO state/progress, `target="_blank"` / Cmd+Click new
//! tabs, pinch/keyboard zoom, native Find in Page, downloads, Web Inspector, and JS/file dialogs.

#[cfg(target_os = "macos")]
mod config;
#[cfg(target_os = "macos")]
mod delegate;
#[cfg(target_os = "macos")]
mod pool;
#[cfg(target_os = "macos")]
mod view;

#[cfg(target_os = "macos")]
pub const NAME: &str = "deskfolk.web";

#[cfg(target_os = "macos")]
pub fn register(app_view: &nsh_platform_macos::AppView, mtm: objc2::MainThreadMarker) {
    use std::rc::Rc;
    use nsh_platform_macos::{ComponentContext, NativeComponent};

    app_view.register_component(
        NAME,
        Rc::new(move |context: ComponentContext| -> Box<dyn NativeComponent> {
            Box::new(view::WebBrowser::new(mtm, context))
        }),
    );
}

#[cfg(target_os = "macos")]
pub fn warm_up(mtm: objc2::MainThreadMarker) {
    pool::schedule_warm_up(mtm);
}

#[cfg(target_os = "macos")]
pub fn preconnect(_mtm: objc2::MainThreadMarker, url: &str) {
    pool::preconnect(url);
}

#[cfg(target_os = "macos")]
pub fn start_preload(_mtm: objc2::MainThreadMarker, url: &str) {
    pool::start_preload(url);
}
