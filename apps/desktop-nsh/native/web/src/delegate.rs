//! Full `WKNavigationDelegate` + `WKUIDelegate` + `WKDownloadDelegate` + `WKScriptMessageHandler`
//! + KVO observer for `deskfolk.web`.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::ffi::c_void;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use block2::Block;
use nsh_platform_macos::ComponentContext;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool, NSObject, NSObjectProtocol};
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
use objc2_app_kit::{
    NSAlert, NSAlertFirstButtonReturn, NSEventModifierFlags, NSModalResponseOK, NSOpenPanel,
    NSTextField, NSWorkspace,
};
use objc2_foundation::{
    NSArray, NSDictionary, NSKeyValueObservingOptions, NSPoint, NSRect, NSSize, NSString, NSURL,
};
use serde_json::json;

pub const KVO_KEYS: [&str; 7] = [
    "estimatedProgress",
    "URL",
    "title",
    "loading",
    "canGoBack",
    "canGoForward",
    "hasOnlySecureContent",
];

#[derive(Clone, PartialEq)]
struct StateSnapshot {
    url: String,
    title: String,
    loading: bool,
    progress_pct: u32,
    can_go_back: bool,
    can_go_forward: bool,
    secure: bool,
}

struct DownloadEntry {
    download: Retained<AnyObject>,
    filename: String,
    path: Option<String>,
}

pub struct DelegateIvars {
    context: ComponentContext,
    has_real_load: Cell<bool>,
    last_state: RefCell<Option<StateSnapshot>>,
    last_progress_emit: Cell<Option<Instant>>,
    downloads: RefCell<HashMap<usize, DownloadEntry>>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = DelegateIvars]
    #[name = "DeskfolkWebDelegate"]
    pub struct WebDelegate;

    unsafe impl NSObjectProtocol for WebDelegate {}

    impl WebDelegate {
        // --- KVO on WKWebView ---
        #[unsafe(method(observeValueForKeyPath:ofObject:change:context:))]
        fn observe_value(
            &self,
            _key_path: Option<&NSString>,
            object: Option<&AnyObject>,
            _change: Option<&NSDictionary<NSString, AnyObject>>,
            _context: *mut c_void,
        ) {
            if let Some(web) = object {
                self.emit_state(web);
            }
        }

        // --- WKScriptMessageHandler ---
        #[unsafe(method(userContentController:didReceiveScriptMessage:))]
        fn did_receive_script_message(&self, _controller: &AnyObject, message: &AnyObject) {
            let body: Option<Retained<AnyObject>> = unsafe { msg_send![message, body] };
            let Some(body) = body else { return };
            let raw: Retained<NSString> = unsafe { msg_send![&body, description] };
            let text = raw.to_string();
            let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&text) else { return };
            match parsed["type"].as_str() {
                Some("hover") => {
                    let url = parsed["url"].as_str().unwrap_or_default();
                    if is_http_url(url) {
                        crate::pool::preconnect(url);
                    }
                    self.ivars().context.emit("hover", json!({ "url": url }));
                }
                Some("favicon") => {
                    if let Some(url) = parsed["url"].as_str() {
                        if url.starts_with("data:image/") && url.len() <= 65_536 {
                            self.ivars().context.emit("favicon", json!({ "url": url }));
                        }
                    }
                }
                _ => {}
            }
        }

        // --- WKNavigationDelegate ---
        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        fn decide_navigation_action(
            &self,
            _web: &AnyObject,
            action: &AnyObject,
            decide: &Block<dyn Fn(isize)>,
        ) {
            let (has_target, main_frame, url_str, nav_type, mods, button, wants_dl) = unsafe {
                let frame: Option<Retained<AnyObject>> = msg_send![action, targetFrame];
                let has_target = frame.is_some();
                let main_frame = frame.as_ref().is_none_or(|f| {
                    let b: Bool = msg_send![&**f, isMainFrame];
                    b.as_bool()
                });
                let request: Retained<AnyObject> = msg_send![action, request];
                let url: Option<Retained<NSURL>> = msg_send![&request, URL];
                let url_str = url
                    .and_then(|u| u.absoluteString())
                    .map(|s| s.to_string())
                    .unwrap_or_default();
                let nav_type: isize = msg_send![action, navigationType];
                let mods_raw: usize = msg_send![action, modifierFlags];
                let mods = NSEventModifierFlags::from_bits_truncate(mods_raw);
                let button: isize = msg_send![action, buttonNumber];
                let can_dl: Bool = msg_send![action, respondsToSelector: sel!(shouldPerformDownload)];
                let wants_dl = if can_dl.as_bool() {
                    let d: Bool = msg_send![action, shouldPerformDownload];
                    d.as_bool()
                } else {
                    false
                };
                (has_target, main_frame, url_str, nav_type, mods, button, wants_dl)
            };

            // target="_blank" or window.open() → start loading immediately & open a new web tab.
            if !has_target && is_http_url(&url_str) {
                crate::pool::start_preload(&url_str);
                self.ivars()
                    .context
                    .emit("newTab", json!({ "url": url_str, "background": false }));
                decide.call((0,)); // WKNavigationActionPolicyCancel
                return;
            }

            // Cmd+Click or Middle-Click (buttonNumber == 2) on a link → open in a new tab like Chrome.
            // WKNavigationTypeLinkActivated = 0.
            let cmd = mods.contains(NSEventModifierFlags::Command);
            let shift = mods.contains(NSEventModifierFlags::Shift);
            if nav_type == 0 && (cmd || button == 2) && is_http_url(&url_str) {
                let background = !shift;
                if !background {
                    crate::pool::start_preload(&url_str);
                }
                self.ivars()
                    .context
                    .emit("newTab", json!({ "url": url_str, "background": background }));
                decide.call((0,));
                return;
            }

            // External app schemes (mailto:, tel:, slack:, vscode:, …) open via macOS NSWorkspace.
            if main_frame && is_external_scheme(&url_str) {
                if let Some(nsurl) = NSURL::URLWithString(&NSString::from_str(&url_str)) {
                    NSWorkspace::sharedWorkspace().openURL(&nsurl);
                }
                decide.call((0,));
                return;
            }

            if wants_dl {
                decide.call((2,)); // WKNavigationActionPolicyDownload
            } else {
                decide.call((1,)); // WKNavigationActionPolicyAllow
            }
        }

        #[unsafe(method(webView:decidePolicyForNavigationResponse:decisionHandler:))]
        fn decide_navigation_response(
            &self,
            _web: &AnyObject,
            response: &AnyObject,
            decide: &Block<dyn Fn(isize)>,
        ) {
            let (can_show, is_attachment) = unsafe {
                let shows: Bool = msg_send![response, canShowMIMEType];
                let url_resp: Option<Retained<AnyObject>> = msg_send![response, response];
                let is_attachment = url_resp.is_some_and(|r| response_is_attachment(&r));
                (shows.as_bool(), is_attachment)
            };
            if is_attachment || !can_show {
                decide.call((2,)); // WKNavigationResponsePolicyDownload
            } else {
                decide.call((1,)); // WKNavigationResponsePolicyAllow
            }
        }

        #[unsafe(method(webView:navigationAction:didBecomeDownload:))]
        fn action_did_become_download(&self, _web: &AnyObject, _action: &AnyObject, download: &AnyObject) {
            self.adopt_download(download);
        }

        #[unsafe(method(webView:navigationResponse:didBecomeDownload:))]
        fn response_did_become_download(&self, _web: &AnyObject, _response: &AnyObject, download: &AnyObject) {
            self.adopt_download(download);
        }

        #[unsafe(method(webView:didStartProvisionalNavigation:))]
        fn did_start_provisional(&self, web: &AnyObject, _nav: Option<&AnyObject>) {
            self.mark_if_real_url(web);
            self.ivars().context.emit("hover", json!({ "url": "" }));
            self.emit_state(web);
        }

        #[unsafe(method(webView:didCommitNavigation:))]
        fn did_commit(&self, web: &AnyObject, _nav: Option<&AnyObject>) {
            self.mark_if_real_url(web);
            self.ivars().context.emit("hover", json!({ "url": "" }));
            self.emit_state(web);
        }

        #[unsafe(method(webView:didFinishNavigation:))]
        fn did_finish(&self, web: &AnyObject, _nav: Option<&AnyObject>) {
            self.mark_if_real_url(web);
            self.emit_state(web);
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn did_fail_provisional(&self, web: &AnyObject, _nav: Option<&AnyObject>, error: &AnyObject) {
            self.handle_error(web, error);
        }

        #[unsafe(method(webView:didFailNavigation:withError:))]
        fn did_fail(&self, web: &AnyObject, _nav: Option<&AnyObject>, error: &AnyObject) {
            self.handle_error(web, error);
        }

        #[unsafe(method(webViewWebContentProcessDidTerminate:))]
        fn process_did_terminate(&self, _web: &AnyObject) {
            self.ivars().context.emit(
                "error",
                json!({
                    "message": "The web content process terminated",
                    "code": "ERR_WEBVIEW_TERMINATED"
                }),
            );
        }

        // --- WKUIDelegate ---
        #[unsafe(method(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:))]
        fn create_web_view(
            &self,
            _web: &AnyObject,
            _config: &AnyObject,
            action: &AnyObject,
            _features: &AnyObject,
        ) -> *mut AnyObject {
            let url_str = unsafe {
                let request: Retained<AnyObject> = msg_send![action, request];
                let url: Option<Retained<NSURL>> = msg_send![&request, URL];
                url.and_then(|u| u.absoluteString())
                    .map(|s| s.to_string())
                    .unwrap_or_default()
            };
            if is_http_url(&url_str) {
                crate::pool::start_preload(&url_str);
                self.ivars()
                    .context
                    .emit("newTab", json!({ "url": url_str, "background": false }));
            }
            std::ptr::null_mut()
        }

        #[unsafe(method(webView:runJavaScriptAlertPanelWithMessage:initiatedByFrame:completionHandler:))]
        fn js_alert(
            &self,
            _web: &AnyObject,
            message: &NSString,
            _frame: &AnyObject,
            completion: &Block<dyn Fn()>,
        ) {
            let alert = NSAlert::new(self.mtm());
            alert.setMessageText(message);
            alert.addButtonWithTitle(&NSString::from_str("OK"));
            alert.runModal();
            completion.call(());
        }

        #[unsafe(method(webView:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:))]
        fn js_confirm(
            &self,
            _web: &AnyObject,
            message: &NSString,
            _frame: &AnyObject,
            completion: &Block<dyn Fn(Bool)>,
        ) {
            let alert = NSAlert::new(self.mtm());
            alert.setMessageText(message);
            alert.addButtonWithTitle(&NSString::from_str("OK"));
            alert.addButtonWithTitle(&NSString::from_str("Cancel"));
            let resp = alert.runModal();
            completion.call((Bool::new(resp == NSAlertFirstButtonReturn),));
        }

        #[unsafe(method(webView:runJavaScriptTextInputPanelWithPrompt:defaultText:initiatedByFrame:completionHandler:))]
        fn js_prompt(
            &self,
            _web: &AnyObject,
            prompt: &NSString,
            default_text: Option<&NSString>,
            _frame: &AnyObject,
            completion: &Block<dyn Fn(*const NSString)>,
        ) {
            let mtm = self.mtm();
            let alert = NSAlert::new(mtm);
            alert.setMessageText(prompt);
            alert.addButtonWithTitle(&NSString::from_str("OK"));
            alert.addButtonWithTitle(&NSString::from_str("Cancel"));
            let field = NSTextField::initWithFrame(
                NSTextField::alloc(mtm),
                NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(280.0, 24.0)),
            );
            if let Some(def) = default_text {
                field.setStringValue(def);
            }
            alert.setAccessoryView(Some(&field));
            let resp = alert.runModal();
            if resp == NSAlertFirstButtonReturn {
                let value = field.stringValue();
                completion.call((Retained::as_ptr(&value),));
            } else {
                completion.call((std::ptr::null(),));
            }
        }

        #[unsafe(method(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:))]
        fn run_open_panel(
            &self,
            _web: &AnyObject,
            parameters: &AnyObject,
            _frame: &AnyObject,
            completion: &Block<dyn Fn(*const NSArray<NSURL>)>,
        ) {
            let mtm = self.mtm();
            let (multi, dirs) = unsafe {
                let m: Bool = msg_send![parameters, allowsMultipleSelection];
                let d: Bool = msg_send![parameters, allowsDirectories];
                (m.as_bool(), d.as_bool())
            };
            let panel = NSOpenPanel::openPanel(mtm);
            panel.setCanChooseFiles(true);
            panel.setCanChooseDirectories(dirs);
            panel.setAllowsMultipleSelection(multi);
            let resp = panel.runModal();
            if resp == NSModalResponseOK {
                let urls = panel.URLs();
                completion.call((Retained::as_ptr(&urls),));
            } else {
                completion.call((std::ptr::null(),));
            }
        }

        // --- WKDownloadDelegate ---
        #[unsafe(method(download:decideDestinationUsingResponse:suggestedFilename:completionHandler:))]
        fn download_decide_destination(
            &self,
            download: &AnyObject,
            _response: &AnyObject,
            suggested_filename: &NSString,
            completion: &Block<dyn Fn(*const NSURL)>,
        ) {
            let raw_name = suggested_filename.to_string();
            let safe_name = sanitize_filename(&raw_name);
            let dest = unique_download_path(&safe_name);
            let path_str = dest.to_string_lossy().into_owned();
            let key = download as *const AnyObject as usize;
            if let Some(entry) = self.ivars().downloads.borrow_mut().get_mut(&key) {
                entry.filename = dest
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| safe_name.clone());
                entry.path = Some(path_str.clone());
            }
            let final_name = dest
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or(safe_name);
            self.ivars().context.emit(
                "download",
                json!({ "state": "started", "filename": final_name, "path": path_str }),
            );
            let file_url = NSURL::fileURLWithPath(&NSString::from_str(&path_str));
            completion.call((Retained::as_ptr(&file_url),));
        }

        #[unsafe(method(downloadDidFinish:))]
        fn download_did_finish(&self, download: &AnyObject) {
            let key = download as *const AnyObject as usize;
            if let Some(entry) = self.ivars().downloads.borrow_mut().remove(&key) {
                self.ivars().context.emit(
                    "download",
                    json!({
                        "state": "finished",
                        "filename": entry.filename,
                        "path": entry.path.unwrap_or_default()
                    }),
                );
            }
        }

        #[unsafe(method(download:didFailWithError:resumeData:))]
        fn download_did_fail(
            &self,
            download: &AnyObject,
            error: &AnyObject,
            _resume_data: Option<&AnyObject>,
        ) {
            let key = download as *const AnyObject as usize;
            let message: Retained<NSString> = unsafe { msg_send![error, localizedDescription] };
            if let Some(entry) = self.ivars().downloads.borrow_mut().remove(&key) {
                self.ivars().context.emit(
                    "download",
                    json!({
                        "state": "failed",
                        "filename": entry.filename,
                        "message": message.to_string()
                    }),
                );
            }
        }
    }
);

impl WebDelegate {
    pub fn new(mtm: MainThreadMarker, context: ComponentContext) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(DelegateIvars {
            context,
            has_real_load: Cell::new(false),
            last_state: RefCell::new(None),
            last_progress_emit: Cell::new(None),
            downloads: RefCell::new(HashMap::new()),
        });
        unsafe { msg_send![super(this), init] }
    }

    pub fn mark_real_load(&self) {
        self.ivars().has_real_load.set(true);
    }

    pub fn attach_kvo(&self, web: &AnyObject) {
        let opts = NSKeyValueObservingOptions::New;
        unsafe {
            for key in KVO_KEYS {
                let _: () = msg_send![
                    web,
                    addObserver: self,
                    forKeyPath: &*NSString::from_str(key),
                    options: opts,
                    context: std::ptr::null_mut::<c_void>()
                ];
            }
        }
    }

    pub fn detach_kvo(&self, web: &AnyObject) {
        unsafe {
            for key in KVO_KEYS {
                let _: () = msg_send![
                    web,
                    removeObserver: self,
                    forKeyPath: &*NSString::from_str(key)
                ];
            }
        }
    }

    pub fn cancel_downloads(&self) {
        let entries: Vec<DownloadEntry> = self.ivars().downloads.borrow_mut().drain().map(|(_, v)| v).collect();
        for entry in entries {
            unsafe {
                let _: () = msg_send![&entry.download, cancel: std::ptr::null::<AnyObject>()];
            }
        }
    }

    fn adopt_download(&self, download: &AnyObject) {
        let key = download as *const AnyObject as usize;
        // SAFETY: retain the download object so it stays alive until finished/failed.
        let Some(retained) = (unsafe { Retained::retain(download as *const AnyObject as *mut AnyObject) }) else {
            return;
        };
        unsafe {
            let _: () = msg_send![&retained, setDelegate: self];
        }
        self.ivars().downloads.borrow_mut().insert(
            key,
            DownloadEntry {
                download: retained,
                filename: String::new(),
                path: None,
            },
        );
    }

    fn mark_if_real_url(&self, web: &AnyObject) {
        let url: Option<Retained<NSURL>> = unsafe { msg_send![web, URL] };
        if let Some(s) = url.and_then(|u| u.absoluteString()).map(|s| s.to_string()) {
            if is_http_url(&s) {
                self.ivars().has_real_load.set(true);
            }
        }
    }

    pub fn emit_state(&self, web: &AnyObject) {
        let (url, title, loading, progress, can_go_back, can_go_forward, secure) = unsafe {
            let url: Option<Retained<NSURL>> = msg_send![web, URL];
            let title: Option<Retained<NSString>> = msg_send![web, title];
            let loading: Bool = msg_send![web, isLoading];
            let progress: f64 = msg_send![web, estimatedProgress];
            let back: Bool = msg_send![web, canGoBack];
            let forward: Bool = msg_send![web, canGoForward];
            let secure: Bool = msg_send![web, hasOnlySecureContent];
            (
                url.and_then(|u| u.absoluteString())
                    .map(|s| s.to_string())
                    .unwrap_or_default(),
                title.map(|t| t.to_string()).unwrap_or_default(),
                loading.as_bool(),
                progress,
                back.as_bool(),
                forward.as_bool(),
                secure.as_bool(),
            )
        };
        // Ignore the pre-warmed spare's initial `about:blank` before any real URL was requested.
        if !self.ivars().has_real_load.get() && (url.is_empty() || url == "about:blank") {
            return;
        }
        let progress_pct = (progress.clamp(0.0, 1.0) * 100.0).round() as u32;
        let next = StateSnapshot {
            url: url.clone(),
            title: title.clone(),
            loading,
            progress_pct,
            can_go_back,
            can_go_forward,
            secure,
        };
        {
            let mut last = self.ivars().last_state.borrow_mut();
            if let Some(prev) = last.as_ref() {
                if prev == &next {
                    return;
                }
                let only_progress = prev.url == next.url
                    && prev.title == next.title
                    && prev.loading == next.loading
                    && prev.can_go_back == next.can_go_back
                    && prev.can_go_forward == next.can_go_forward
                    && prev.secure == next.secure;
                if only_progress && next.progress_pct < 100 {
                    let delta = next.progress_pct.abs_diff(prev.progress_pct);
                    let too_soon = self
                        .ivars()
                        .last_progress_emit
                        .get()
                        .is_some_and(|t| t.elapsed() < Duration::from_millis(80));
                    if delta < 8 && too_soon {
                        return;
                    }
                }
            }
            *last = Some(next);
            self.ivars().last_progress_emit.set(Some(Instant::now()));
        }
        self.ivars().context.emit(
            "state",
            json!({
                "url": url,
                "title": title,
                "loading": loading,
                "progress": (progress_pct as f64) / 100.0,
                "canGoBack": can_go_back,
                "canGoForward": can_go_forward,
                "secure": secure,
            }),
        );
    }

    fn handle_error(&self, web: &AnyObject, error: &AnyObject) {
        let (domain, code, message): (String, isize, String) = unsafe {
            let d: Retained<NSString> = msg_send![error, domain];
            let c: isize = msg_send![error, code];
            let m: Retained<NSString> = msg_send![error, localizedDescription];
            (d.to_string(), c, m.to_string())
        };
        // Ignore benign cancellations that happen constantly on redirects, rapid clicks, Stop,
        // SPA transitions, and responses converted into downloads.
        if (domain == "NSURLErrorDomain" && code == -999)
            || (domain == "WebKitErrorDomain" && (code == 102 || code == 204))
        {
            self.emit_state(web);
            return;
        }
        self.emit_state(web);
        self.ivars().context.emit(
            "error",
            json!({
                "message": message,
                "code": format!("{domain}:{code}"),
            }),
        );
    }
}

fn is_http_url(url: &str) -> bool {
    let lower = url.get(..8).unwrap_or(url).to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

fn is_external_scheme(url: &str) -> bool {
    let Some(colon) = url.find(':') else { return false };
    let scheme = url[..colon].to_ascii_lowercase();
    !matches!(
        scheme.as_str(),
        "" | "http" | "https" | "about" | "blob" | "data" | "javascript" | "file"
    )
}

fn response_is_attachment(response: &AnyObject) -> bool {
    unsafe {
        let is_http: Bool = msg_send![response, respondsToSelector: sel!(allHeaderFields)];
        if !is_http.as_bool() {
            return false;
        }
        let headers: Option<Retained<NSDictionary<NSString, AnyObject>>> =
            msg_send![response, allHeaderFields];
        let Some(headers) = headers else { return false };
        for key in ["Content-Disposition", "content-disposition"] {
            if let Some(val) = headers.objectForKey(&NSString::from_str(key)) {
                let s: Retained<NSString> = msg_send![&*val, description];
                if s.to_string().to_ascii_lowercase().contains("attachment") {
                    return true;
                }
            }
        }
        false
    }
}

fn sanitize_filename(raw: &str) -> String {
    let base = Path::new(raw)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let cleaned: String = base
        .chars()
        .map(|c| if c == '/' || c == '\\' || c == '\0' { '_' } else { c })
        .collect();
    if cleaned.trim().is_empty() || cleaned == "." || cleaned == ".." {
        "download".to_owned()
    } else {
        cleaned
    }
}

fn unique_download_path(filename: &str) -> PathBuf {
    let dir = std::env::var_os("HOME")
        .map(|h| PathBuf::from(h).join("Downloads"))
        .unwrap_or_else(|| PathBuf::from("/tmp"));
    let _ = std::fs::create_dir_all(&dir);
    let candidate = dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let path = Path::new(filename);
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| filename.to_owned());
    let ext = path
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    for n in 1..10_000 {
        let next = dir.join(format!("{stem} ({n}){ext}"));
        if !next.exists() {
            return next;
        }
    }
    dir.join(format!("{stem}-download{ext}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_and_filename_helpers_work() {
        assert!(is_http_url("https://example.com"));
        assert!(is_http_url("HTTP://localhost:3000"));
        assert!(!is_http_url("about:blank"));
        assert!(is_external_scheme("mailto:a@b.com"));
        assert!(is_external_scheme("vscode://file/tmp"));
        assert!(!is_external_scheme("https://example.com"));
        assert!(!is_external_scheme("javascript:void(0)"));
        assert_eq!(sanitize_filename("../evil/report.pdf"), "report.pdf");
        assert_eq!(sanitize_filename(""), "download");
    }
}
