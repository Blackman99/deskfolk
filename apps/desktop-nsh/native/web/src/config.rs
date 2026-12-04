//! `WKWebViewConfiguration` setup, theme styling, and lightweight page bridge script.

use std::ffi::CStr;
use std::sync::OnceLock;

use objc2::rc::{Allocated, Retained};
use objc2::runtime::{AnyClass, AnyObject, Bool};
use objc2::{msg_send, sel};
use objc2_app_kit::{NSAppearance, NSAppearanceNameAqua, NSAppearanceNameDarkAqua, NSColor};
use objc2_foundation::NSString;

pub const BRIDGE_NAME: &str = "deskfolkWeb";

pub const DEFAULT_MACOS_UA: &str =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15";

/// Lightweight page script injected once at DocumentEnd in the main frame:
/// - Reports hovered `<a href>` URLs (passive listeners, deduplicated) for Chrome's bottom-left
///   preview AND native origin preconnect (`_preconnectToServer:`).
/// - Defers favicon extraction past initial paint/hydration so it never competes with critical
///   page resources.
/// - Exposes `__dfCountFind(query, caseSensitive)` for fast `active / total` find-in-page counts.
const PAGE_BRIDGE_JS: &str = r#"(function(){
if(window.__dfWebBridge)return;
window.__dfWebBridge=true;
function post(msg){
  try{window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.deskfolkWeb&&window.webkit.messageHandlers.deskfolkWeb.postMessage(JSON.stringify(msg));}catch(_){}
}
var lastHover="";
function setHover(url){
  var u=url||"";
  if(u===lastHover)return;
  lastHover=u;
  post({type:"hover",url:u});
}
function linkHref(el){
  while(el&&el.nodeType===1){
    if(el.tagName==="A"&&el.href){
      var h=el.href;
      if(/^https?:\/\//i.test(h)||/^mailto:/i.test(h))return h;
      return "";
    }
    el=el.parentElement;
  }
  return "";
}
document.addEventListener("mouseover",function(e){setHover(linkHref(e.target));},{passive:true,capture:true});
document.addEventListener("mouseout",function(e){if(!e.relatedTarget||!linkHref(e.relatedTarget))setHover("");},{passive:true,capture:true});
document.addEventListener("focusin",function(e){setHover(linkHref(e.target));},{passive:true,capture:true});
document.addEventListener("focusout",function(){setHover("");},{passive:true,capture:true});
window.addEventListener("blur",function(){setHover("");},{passive:true});
document.addEventListener("visibilitychange",function(){if(document.hidden)setHover("");},{passive:true});

var lastIcon="";
var iconReq=0;
var iconTimer=0;
function emitDataIcon(href){
  var seq=++iconReq;
  function sendPng(img){
    if(seq!==iconReq)return;
    try{
      var c=document.createElement("canvas");
      c.width=32;c.height=32;
      var ctx=c.getContext("2d");
      if(!ctx)return;
      ctx.drawImage(img,0,0,32,32);
      var data=c.toDataURL("image/png");
      if(data&&data.length<=65536)post({type:"favicon",url:data});
    }catch(_){}
  }
  function loadImg(src,cors){
    var img=new Image();
    if(cors)img.crossOrigin="anonymous";
    img.onload=function(){sendPng(img);};
    img.src=src;
  }
  if(/^data:image\//i.test(href)){
    if(href.length<=65536&&!/^data:image\/svg/i.test(href)){post({type:"favicon",url:href});return;}
    loadImg(href,false);
    return;
  }
  try{
    var sameOrigin=new URL(href,document.baseURI).origin===location.origin;
    if(sameOrigin&&typeof fetch==="function"){
      fetch(href,{credentials:"include",priority:"low"}).then(function(r){return r.ok?r.blob():null;}).then(function(b){
        if(!b||seq!==iconReq)return;
        var obj=URL.createObjectURL(b);
        var img=new Image();
        img.onload=function(){sendPng(img);URL.revokeObjectURL(obj);};
        img.onerror=function(){URL.revokeObjectURL(obj);};
        img.src=obj;
      }).catch(function(){});
      return;
    }
    loadImg(href,true);
  }catch(_){}
}
function pickFavicon(){
  try{
    if(!/^https?:$/i.test(location.protocol))return;
    var links=document.querySelectorAll('link[rel~="icon"],link[rel="shortcut icon"],link[rel="apple-touch-icon"]');
    var best="";
    var bestScore=-1;
    for(var i=0;i<links.length;i++){
      var l=links[i];
      var href=l.getAttribute("href");
      if(!href)continue;
      var rel=(l.getAttribute("rel")||"").toLowerCase();
      var score=rel.indexOf("apple-touch")>=0?1:2;
      if(/\.png(\?|$)/i.test(href))score+=2;
      else if(/\.svg(\?|$)/i.test(href))score+=1;
      if(score>bestScore){
        bestScore=score;
        best=new URL(href,document.baseURI).href;
      }
    }
    if(!best)best=location.origin+"/favicon.ico";
    if(best!==lastIcon){
      lastIcon=best;
      emitDataIcon(best);
    }
  }catch(_){}
}
function scheduleFavicon(delay){
  if(iconTimer)clearTimeout(iconTimer);
  iconTimer=setTimeout(function(){iconTimer=0;pickFavicon();},delay);
}
scheduleFavicon(300);
if(document.head){
  try{
    new MutationObserver(function(muts){
      for(var i=0;i<muts.length;i++){
        var t=muts[i].target;
        if(t&&t.tagName==="LINK"){scheduleFavicon(500);return;}
      }
    }).observe(document.head,{childList:true,subtree:true,attributes:true,attributeFilter:["href","rel"]});
  }catch(_){}
}

window.__dfCountFind=function(query,caseSensitive){
  if(!query)return JSON.stringify({total:0,active:0});
  var needle=caseSensitive?query:query.toLowerCase();
  var qlen=needle.length;
  var sel=window.getSelection();
  var selRange=sel&&sel.rangeCount>0?sel.getRangeAt(0):null;
  var total=0;
  var active=0;
  var walker=document.createTreeWalker(document.body||document.documentElement,NodeFilter.SHOW_TEXT,{
    acceptNode:function(node){
      var p=node.parentElement;
      if(!p)return NodeFilter.FILTER_REJECT;
      var tag=p.tagName;
      if(tag==="SCRIPT"||tag==="STYLE"||tag==="NOSCRIPT"||tag==="TEMPLATE")return NodeFilter.FILTER_REJECT;
      if(p.offsetParent===null&&getComputedStyle(p).position!=="fixed")return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  var node;
  while((node=walker.nextNode())){
    var raw=node.nodeValue;
    if(!raw)continue;
    var hay=caseSensitive?raw:raw.toLowerCase();
    var idx=0;
    while((idx=hay.indexOf(needle,idx))!==-1){
      total++;
      if(active===0&&selRange&&selRange.startContainer===node&&selRange.startOffset<=idx&&selRange.endOffset>=idx+qlen){
        active=total;
      }
      idx+=qlen;
      if(total>=1000)return JSON.stringify({total:total,active:active});
    }
  }
  return JSON.stringify({total:total,active:active});
};
})();"#;

/// Loads `/System/Library/Frameworks/WebKit.framework/WebKit` once per process.
pub fn load_webkit() -> bool {
    static LOADED: OnceLock<bool> = OnceLock::new();
    *LOADED.get_or_init(|| {
        let handle = unsafe {
            libc::dlopen(
                c"/System/Library/Frameworks/WebKit.framework/WebKit".as_ptr(),
                libc::RTLD_LAZY | libc::RTLD_LOCAL,
            )
        };
        !handle.is_null()
    })
}

pub fn wk_class(name: &CStr) -> Option<&'static AnyClass> {
    if !load_webkit() {
        return None;
    }
    AnyClass::get(name)
}

/// Expands Foundation's shared `NSURLCache` from macOS's tiny default (512 KB / 10 MB) to a
/// browser-grade cache (64 MB RAM / 256 MB disk) once per process.
pub fn configure_url_cache() {
    static DONE: OnceLock<()> = OnceLock::new();
    DONE.get_or_init(|| unsafe {
        let Some(cls) = AnyClass::get(c"NSURLCache") else { return };
        let shared: Option<Retained<AnyObject>> = msg_send![cls, sharedURLCache];
        if let Some(cache) = shared {
            let _: () = msg_send![&cache, setMemoryCapacity: 64usize * 1024 * 1024];
            let _: () = msg_send![&cache, setDiskCapacity: 256usize * 1024 * 1024];
        }
    });
}

/// Builds a Chrome-tuned `WKWebViewConfiguration` sharing `process_pool` and the default persistent
/// `WKWebsiteDataStore` (cookies, localStorage, IndexedDB, HTTP/2 & HTTP/3 connection pools).
pub fn build_configuration(process_pool: Option<&AnyObject>) -> Option<Retained<AnyObject>> {
    configure_url_cache();
    unsafe {
        let config: Retained<AnyObject> = msg_send![wk_class(c"WKWebViewConfiguration")?, new];
        if let Some(pool) = process_pool {
            let _: () = msg_send![&config, setProcessPool: pool];
        }
        // Explicitly touch the default persistent data store so all tabs share logins & cache.
        if let Some(store_cls) = wk_class(c"WKWebsiteDataStore") {
            let store: Option<Retained<AnyObject>> = msg_send![store_cls, defaultDataStore];
            if let Some(store) = store {
                let _: () = msg_send![&config, setWebsiteDataStore: &*store];
            }
        }
        // Desktop layout + JS enabled.
        let webpage_prefs: Option<Retained<AnyObject>> = msg_send![&config, defaultWebpagePreferences];
        if let Some(wp) = webpage_prefs {
            let _: () = msg_send![&wp, setAllowsContentJavaScript: Bool::YES];
            let can_mode: Bool = msg_send![&wp, respondsToSelector: sel!(setPreferredContentMode:)];
            if can_mode.as_bool() {
                // WKContentModeDesktop = 2
                let _: () = msg_send![&wp, setPreferredContentMode: 2isize];
            }
        }
        // Preferences: HTML5 fullscreen, Web Inspector, disable Safe Browsing network stalls,
        // block unprompted popups.
        let prefs: Option<Retained<AnyObject>> = msg_send![&config, preferences];
        if let Some(prefs) = prefs {
            let _: () = msg_send![&prefs, setJavaScriptCanOpenWindowsAutomatically: Bool::NO];
            let can_fraud: Bool = msg_send![&prefs, respondsToSelector: sel!(setFraudulentWebsiteWarningEnabled:)];
            if can_fraud.as_bool() {
                let _: () = msg_send![&prefs, setFraudulentWebsiteWarningEnabled: Bool::NO];
            }
            let can_fs: Bool = msg_send![&prefs, respondsToSelector: sel!(setElementFullscreenEnabled:)];
            if can_fs.as_bool() {
                let _: () = msg_send![&prefs, setElementFullscreenEnabled: Bool::YES];
            }
            if let Some(num_cls) = AnyClass::get(c"NSNumber") {
                let yes: Retained<AnyObject> = msg_send![num_cls, numberWithBool: true];
                let _: () = msg_send![&prefs, setValue: &*yes, forKey: &*NSString::from_str("developerExtrasEnabled")];
            }
        }
        let can_airplay: Bool = msg_send![&config, respondsToSelector: sel!(setAllowsAirPlayForMediaPlayback:)];
        if can_airplay.as_bool() {
            let _: () = msg_send![&config, setAllowsAirPlayForMediaPlayback: Bool::YES];
        }
        // Inject lightweight hover/favicon/find-count bridge into main frame at document end.
        if let Some(script_cls) = wk_class(c"WKUserScript") {
            let content: Retained<AnyObject> = msg_send![&config, userContentController];
            let alloc: Allocated<AnyObject> = msg_send![script_cls, alloc];
            // WKUserScriptInjectionTimeAtDocumentEnd = 1
            let script: Retained<AnyObject> = msg_send![
                alloc,
                initWithSource: &*NSString::from_str(PAGE_BRIDGE_JS),
                injectionTime: 1isize,
                forMainFrameOnly: Bool::YES
            ];
            let _: () = msg_send![&content, addUserScript: &*script];
        }
        Some(config)
    }
}

/// Applies Chrome-level runtime properties to a `WKWebView`:
/// opaque Metal backing (`drawsBackground = true`), back/forward swipe, pinch magnification,
/// link preview, Web Inspector, modern Safari UA, and theme-matched overscroll background.
pub fn tune_web_view(web: &AnyObject, dark: bool) {
    unsafe {
        let _: () = msg_send![web, setAllowsBackForwardNavigationGestures: Bool::YES];
        let _: () = msg_send![web, setAllowsMagnification: Bool::YES];
        let _: () = msg_send![web, setAllowsLinkPreview: Bool::YES];
        let can_inspect: Bool = msg_send![web, respondsToSelector: sel!(setInspectable:)];
        if can_inspect.as_bool() {
            let _: () = msg_send![web, setInspectable: Bool::YES];
        }
        if let Some(num_cls) = AnyClass::get(c"NSNumber") {
            // Opaque backing avoids alpha-compositing every frame during 120Hz scrolling.
            let yes: Retained<AnyObject> = msg_send![num_cls, numberWithBool: true];
            let _: () = msg_send![web, setValue: &*yes, forKey: &*NSString::from_str("drawsBackground")];
        }
        let ua = NSString::from_str(DEFAULT_MACOS_UA);
        let _: () = msg_send![web, setCustomUserAgent: Some(&*ua)];
        apply_theme(web, dark);
    }
}

/// Updates `underPageBackgroundColor` and `NSAppearance` so overscroll rubber-banding and
/// `prefers-color-scheme` match Deskfolk's light/dark theme without jarring flashes.
pub fn apply_theme(web: &AnyObject, dark: bool) {
    unsafe {
        let color = if dark {
            NSColor::colorWithSRGBRed_green_blue_alpha(0.11, 0.11, 0.12, 1.0)
        } else {
            NSColor::colorWithSRGBRed_green_blue_alpha(1.0, 1.0, 1.0, 1.0)
        };
        let can_under: Bool = msg_send![web, respondsToSelector: sel!(setUnderPageBackgroundColor:)];
        if can_under.as_bool() {
            let _: () = msg_send![web, setUnderPageBackgroundColor: &*color];
        }
        let name = if dark { NSAppearanceNameDarkAqua } else { NSAppearanceNameAqua };
        if let Some(appearance) = NSAppearance::appearanceNamed(name) {
            let _: () = msg_send![web, setAppearance: Some(&*appearance)];
        }
    }
}
