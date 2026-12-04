//! `NativeComponent` (`deskfolk.web`): owns one `WKWebView`, its KVO/navigation/UI delegate,
//! active/hidden lifecycle suspension, zoom, native Find in Page, and Web Inspector.

use block2::RcBlock;
use nsh_core::JsonValue;
use nsh_platform_macos::{ComponentContext, NativeComponent};
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool};
use objc2::{MainThreadMarker, MainThreadOnly, msg_send, sel};
use objc2_app_kit::{NSView, NSWindow, NSWorkspace};
use objc2_foundation::{NSArray, NSPoint, NSRect, NSSize, NSString, NSURL};
use serde_json::json;

use crate::config::{BRIDGE_NAME, apply_theme, wk_class};
use crate::delegate::WebDelegate;
use crate::pool;

/// Chrome's standard page zoom presets.
const ZOOM_STEPS: &[f64] = &[
    0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 4.0, 5.0,
];

pub struct WebBrowser {
    web: Option<Retained<AnyObject>>,
    config: Option<Retained<AnyObject>>,
    fallback: Retained<NSView>,
    delegate: Retained<WebDelegate>,
    context: ComponentContext,
    loaded_src: Option<String>,
    active: bool,
    dark: bool,
    zoom: f64,
}

impl WebBrowser {
    pub fn new(mtm: MainThreadMarker, context: ComponentContext) -> Self {
        let delegate = WebDelegate::new(mtm, context.clone());
        let fallback = NSView::initWithFrame(
            NSView::alloc(mtm),
            NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(100.0, 100.0)),
        );
        let (web, config, loaded_src) = match pool::take_or_build(false) {
            Some((built, preloaded_url)) => {
                unsafe {
                    let content: Retained<AnyObject> = msg_send![&built.config, userContentController];
                    let _: () = msg_send![
                        &content,
                        addScriptMessageHandler: &*delegate,
                        name: &*NSString::from_str(BRIDGE_NAME)
                    ];
                    let _: () = msg_send![&built.web, setNavigationDelegate: &*delegate];
                    let _: () = msg_send![&built.web, setUIDelegate: &*delegate];
                }
                delegate.attach_kvo(&built.web);
                if preloaded_url.is_some() {
                    delegate.mark_real_load();
                    delegate.emit_state(&built.web);
                }
                (Some(built.web), Some(built.config), preloaded_url)
            }
            None => (None, None, None),
        };
        Self {
            web,
            config,
            fallback,
            delegate,
            context,
            loaded_src,
            active: true,
            dark: false,
            zoom: 1.0,
        }
    }

    fn load_url(&mut self, url_str: &str) {
        let Some(web) = &self.web else { return };
        let trimmed = url_str.trim();
        if trimmed.is_empty() {
            return;
        }
        let Some(nsurl) = NSURL::URLWithString(&NSString::from_str(trimmed)) else {
            return;
        };
        let Some(req_cls) = AnyClass::get(c"NSURLRequest") else {
            return;
        };
        self.loaded_src = Some(trimmed.to_owned());
        self.delegate.mark_real_load();
        unsafe {
            let req: Retained<AnyObject> = msg_send![req_cls, requestWithURL: &*nsurl];
            let _: Option<Retained<AnyObject>> = msg_send![web, loadRequest: &*req];
        }
    }

    fn set_active(&mut self, active: bool) {
        if self.active == active {
            return;
        }
        self.active = active;
        let Some(web) = &self.web else { return };
        unsafe {
            if !active {
                // Resign first responder if this hidden tab held keyboard focus.
                let window: Option<Retained<NSWindow>> = msg_send![web, window];
                if let Some(win) = window {
                    if let Some(first) = win.firstResponder() {
                        let first_ptr = Retained::as_ptr(&first).cast::<u8>();
                        let web_ptr = Retained::as_ptr(web).cast::<u8>();
                        if first_ptr == web_ptr {
                            let _: bool = win.makeFirstResponder(None);
                        } else if let Ok(v) = first.downcast::<NSView>() {
                            let web_view: &NSView = &*(web_ptr as *const NSView);
                            if v.isDescendantOf(web_view) {
                                let _: bool = win.makeFirstResponder(None);
                            }
                        }
                    }
                }
            }
            // Real NSView hidden flag: tells WebKit to suspend background rendering, rAF, and
            // GPU surfaces (NSH's `visibility: hidden` only hides the parent CALayer).
            let _: () = msg_send![web, setHidden: Bool::new(!active)];
        }
    }

    fn set_zoom(&mut self, next: f64) {
        let clamped = next.clamp(0.25, 5.0);
        self.zoom = clamped;
        if let Some(web) = &self.web {
            unsafe {
                let _: () = msg_send![web, setPageZoom: clamped];
            }
        }
        self.context.emit("zoom", json!({ "level": clamped }));
    }

    fn step_zoom(&mut self, dir: i32) {
        let current = self.zoom;
        let next = if dir > 0 {
            ZOOM_STEPS
                .iter()
                .copied()
                .find(|&z| z > current + 0.001)
                .unwrap_or(*ZOOM_STEPS.last().unwrap())
        } else {
            ZOOM_STEPS
                .iter()
                .rev()
                .copied()
                .find(|&z| z < current - 0.001)
                .unwrap_or(ZOOM_STEPS[0])
        };
        self.set_zoom(next);
    }

    fn find_in_page(&self, query: &str, backwards: bool, case_sensitive: bool) {
        let Some(web) = &self.web else { return };
        if query.is_empty() {
            self.clear_find();
            return;
        }
        let context = self.context.clone();
        let query_owned = query.to_owned();
        let web_retained = web.clone();
        unsafe {
            let can_find: Bool =
                msg_send![web, respondsToSelector: sel!(findString:withConfiguration:completionHandler:)];
            if !can_find.as_bool() {
                return;
            }
            let Some(cfg_cls) = wk_class(c"WKFindConfiguration") else { return };
            let cfg: Retained<AnyObject> = msg_send![cfg_cls, new];
            let _: () = msg_send![&cfg, setBackwards: Bool::new(backwards)];
            let _: () = msg_send![&cfg, setCaseSensitive: Bool::new(case_sensitive)];
            let _: () = msg_send![&cfg, setWraps: Bool::YES];

            let block = RcBlock::new(move |result: *mut AnyObject| {
                let found = if result.is_null() {
                    false
                } else {
                    let ok: Bool = msg_send![result, matchFound];
                    ok.as_bool()
                };
                if !found {
                    context.emit("findResult", json!({ "found": false, "activeMatch": 0, "totalMatches": 0 }));
                    return;
                }
                let js = format!(
                    "window.__dfCountFind ? window.__dfCountFind({}, {}) : JSON.stringify({{total:1,active:1}})",
                    serde_json::to_string(&query_owned).unwrap_or_else(|_| "\"\"".to_owned()),
                    if case_sensitive { "true" } else { "false" }
                );
                let count_ctx = context.clone();
                let count_block = RcBlock::new(move |val: *mut AnyObject, _err: *mut AnyObject| {
                    let (mut total, mut active) = (1u64, 1u64);
                    if !val.is_null() {
                        let desc: Retained<NSString> = msg_send![val, description];
                        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&desc.to_string()) {
                            total = v["total"].as_u64().unwrap_or(1).max(1);
                            active = v["active"].as_u64().unwrap_or(1).max(1).min(total);
                        }
                    }
                    count_ctx.emit(
                        "findResult",
                        json!({ "found": true, "activeMatch": active, "totalMatches": total }),
                    );
                });
                let _: () = msg_send![
                    &web_retained,
                    evaluateJavaScript: &*NSString::from_str(&js),
                    completionHandler: &*count_block
                ];
            });
            let _: () = msg_send![
                web,
                findString: &*NSString::from_str(query),
                withConfiguration: &*cfg,
                completionHandler: &*block
            ];
        }
    }

    fn clear_find(&self) {
        let Some(web) = &self.web else { return };
        unsafe {
            let can_find: Bool =
                msg_send![web, respondsToSelector: sel!(findString:withConfiguration:completionHandler:)];
            if can_find.as_bool() {
                if let Some(cfg_cls) = wk_class(c"WKFindConfiguration") {
                    let cfg: Retained<AnyObject> = msg_send![cfg_cls, new];
                    let block = RcBlock::new(|_result: *mut AnyObject| {});
                    let _: () = msg_send![
                        web,
                        findString: &*NSString::from_str(""),
                        withConfiguration: &*cfg,
                        completionHandler: &*block
                    ];
                }
            }
            let _: () = msg_send![
                web,
                evaluateJavaScript: &*NSString::from_str("window.getSelection && window.getSelection().removeAllRanges()"),
                completionHandler: std::ptr::null::<AnyObject>()
            ];
        }
        self.context
            .emit("findResult", json!({ "found": false, "activeMatch": 0, "totalMatches": 0 }));
    }

    fn focus_web(&self) {
        let Some(web) = &self.web else { return };
        unsafe {
            let window: Option<Retained<NSWindow>> = msg_send![web, window];
            if let Some(win) = window {
                let _: Bool = msg_send![&*win, makeFirstResponder: &**web];
            }
        }
    }

    fn open_inspector(&self) {
        let Some(web) = &self.web else { return };
        unsafe {
            let has_inspector: Bool = msg_send![web, respondsToSelector: sel!(_inspector)];
            if has_inspector.as_bool() {
                let inspector: Option<Retained<AnyObject>> = msg_send![web, _inspector];
                if let Some(insp) = inspector {
                    let can_show: Bool = msg_send![&insp, respondsToSelector: sel!(show)];
                    if can_show.as_bool() {
                        let _: () = msg_send![&insp, show];
                    }
                }
            }
        }
    }
}

impl NativeComponent for WebBrowser {
    fn view(&self) -> Retained<NSView> {
        if let Some(web) = &self.web {
            // SAFETY: WKWebView is an NSView subclass.
            let view_ptr = Retained::as_ptr(web) as *mut NSView;
            if let Some(retained) = unsafe { Retained::retain(view_ptr) } {
                return retained;
            }
        }
        self.fallback.clone()
    }

    fn set_prop(&mut self, name: &str, value: Option<&JsonValue>) {
        match name {
            "src" => {
                if let Some(url) = value.and_then(JsonValue::as_str) {
                    if self.loaded_src.as_deref() != Some(url) {
                        self.load_url(url);
                    }
                }
            }
            "active" => {
                let active = value.and_then(JsonValue::as_bool).unwrap_or(true);
                self.set_active(active);
            }
            "dark" => {
                let dark = value.and_then(JsonValue::as_bool).unwrap_or(false);
                if self.dark != dark {
                    self.dark = dark;
                    if let Some(web) = &self.web {
                        apply_theme(web, dark);
                    }
                }
            }
            "userAgent" => {
                if let Some(web) = &self.web {
                    if let Some(ua) = value.and_then(JsonValue::as_str) {
                        if !ua.is_empty() {
                            let s = NSString::from_str(ua);
                            unsafe {
                                let _: () = msg_send![web, setCustomUserAgent: Some(&*s)];
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }

    fn command(&mut self, name: &str, args: &JsonValue) {
        match name {
            "load" => {
                if let Some(url) = args["url"].as_str() {
                    self.load_url(url);
                }
            }
            "reload" => {
                if let Some(web) = &self.web {
                    let hard = args["hard"].as_bool().unwrap_or(false);
                    unsafe {
                        let _: Option<Retained<AnyObject>> = if hard {
                            msg_send![web, reloadFromOrigin]
                        } else {
                            msg_send![web, reload]
                        };
                    }
                }
            }
            "goBack" => {
                if let Some(web) = &self.web {
                    unsafe {
                        let _: Option<Retained<AnyObject>> = msg_send![web, goBack];
                    }
                }
            }
            "goForward" => {
                if let Some(web) = &self.web {
                    unsafe {
                        let _: Option<Retained<AnyObject>> = msg_send![web, goForward];
                    }
                }
            }
            "stopLoading" => {
                if let Some(web) = &self.web {
                    unsafe {
                        let _: () = msg_send![web, stopLoading];
                    }
                }
            }
            "focus" => self.focus_web(),
            "zoomIn" => self.step_zoom(1),
            "zoomOut" => self.step_zoom(-1),
            "zoomReset" => self.set_zoom(1.0),
            "find" => {
                let query = args["query"].as_str().unwrap_or_default();
                let backwards = args["backwards"].as_bool().unwrap_or(false);
                let case_sensitive = args["caseSensitive"].as_bool().unwrap_or(false);
                self.find_in_page(query, backwards, case_sensitive);
            }
            "clearFind" => self.clear_find(),
            "inspect" => self.open_inspector(),
            "revealFile" => {
                if let Some(path) = args["path"].as_str() {
                    let url = NSURL::fileURLWithPath(&NSString::from_str(path));
                    let arr = NSArray::from_retained_slice(&[url]);
                    NSWorkspace::sharedWorkspace().activateFileViewerSelectingURLs(&arr);
                }
            }
            _ => {}
        }
    }
}

impl Drop for WebBrowser {
    fn drop(&mut self) {
        self.delegate.cancel_downloads();
        if let Some(web) = &self.web {
            self.delegate.detach_kvo(web);
            unsafe {
                let _: () = msg_send![web, stopLoading];
                let _: () = msg_send![web, setNavigationDelegate: std::ptr::null::<AnyObject>()];
                let _: () = msg_send![web, setUIDelegate: std::ptr::null::<AnyObject>()];
            }
        }
        if let Some(config) = &self.config {
            unsafe {
                let content: Retained<AnyObject> = msg_send![config, userContentController];
                let _: () = msg_send![
                    &content,
                    removeScriptMessageHandlerForName: &*NSString::from_str(BRIDGE_NAME)
                ];
            }
        }
    }
}
