//! The traffic lights where the Tauri window had them (`v0.5.1:apps/desktop/src-tauri/tauri.macos.conf.json`'s
//! `trafficLightPosition`, x 18, y 28): the close button 18 points in, the three centred on the
//! sidebar's brand row, 26 points down. The page's mac chrome (`window-chrome.ts`) leaves them that
//! room: the brand row starts 84 points in, the folded rail 40 points down. Left where AppKit puts
//! them (about 9 points in, 16 down) they sat on the mark, apart from the row they head.
//!
//! Placed as 0.4.0's window library placed them (`inset_traffic_lights`): the strip they sit in made
//! `y` + a button's height tall, each button moved along at AppKit's own pitch. AppKit lays the
//! title bar out again on its own (a resize, leaving full screen), so every move of a button or of
//! the strip puts them back (`NSViewFrameDidChangeNotification`, posted inside that layout, before
//! the frame is drawn). Full screen keeps AppKit's own title bar: from going in
//! (`windowWillEnterFullScreen:`, [`release`]) until it is left (`windowDidExitFullScreen:`,
//! [`keep`], where AppKit has made the bar anew) nothing is heard or placed.
//!
//! Not even on the way out: on macOS 27.0 the FullScreen bit is gone about 6 ms after
//! `windowWillExitFullScreen:`, while AppKit is still laying the bar out, and 0.9.0 placed seven
//! times there, setting the strip from AppKit's 32 points back to 42 three times. A user's crash on
//! macOS 27.2 has this file's placing inside AppKit's full-screen layout of the bar
//! (`_updateTitlebarContainerViewFrameIfNecessary` ↔ `_syncToolbarPosition`, until the main
//! thread's stack ran out); at which moment of full screen, it does not say. Nothing heard or
//! placed from going in until it is left covers any. A move is placed for the window its view was
//! kept for, not `view.window()`: on the way out a view can be in none.

use std::cell::{Cell, RefCell};

use objc2::rc::{Retained, Weak};
use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol};
use objc2::{MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
use objc2_app_kit::{NSButton, NSView, NSViewFrameDidChangeNotification, NSWindow, NSWindowButton, NSWindowStyleMask};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSPoint, NSRect, NSSize};

/// tao's `trafficLightPosition`: the close button's left edge, and how much taller than a button
/// the strip they sit in is made.
const X: f64 = 18.0;
const Y: f64 = 28.0;
/// Where that put the buttons' middle on this macOS (measured on the 0.4.0 window: a 14-point
/// button 19 points down), the middle of the 46-point brand row that starts 6 points down.
const CENTRE: f64 = 26.0;

thread_local! {
    /// The buttons' pitch as AppKit lays them out (23 points on macOS 26 and later, 20 before),
    /// read before they are first moved: read later it could come from a row half moved back.
    static PITCH: Cell<Option<f64>> = const { Cell::new(None) };
    /// Set while they are being placed: each move posts the notification that places them.
    static PLACING: Cell<bool> = const { Cell::new(false) };
    static OBSERVER: RefCell<Option<Retained<Observer>>> = const { RefCell::new(None) };
    /// The windows whose lights are kept, each with the addresses of the views heard for it.
    static KEPT: RefCell<Vec<(Weak<NSWindow>, Vec<usize>)>> = const { RefCell::new(Vec::new()) };
}

define_class!(
    /// Hears a button or the strip move and puts the lights of that window back.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "DeskfolkNshTrafficLights"]
    struct Observer;

    unsafe impl NSObjectProtocol for Observer {}

    impl Observer {
        #[unsafe(method(moved:))]
        fn moved(&self, notification: &NSNotification) {
            let Some(object) = notification.object() else { return };
            // The window the view was kept for, not the one it is in now (if any).
            let Some(window) = owner(address(&*object)) else { return };
            put(&window);
        }
    }
);

fn observer(mtm: MainThreadMarker) -> Retained<Observer> {
    OBSERVER.with_borrow_mut(|slot| {
        slot.get_or_insert_with(|| {
            let this = Observer::alloc(mtm).set_ivars(());
            unsafe { msg_send![super(this), init] }
        })
        .clone()
    })
}

/// An object's address, how [`KEPT`] knows a view without holding it (and finds it again from a
/// notification's object).
fn address<T: objc2::Message>(object: &T) -> usize {
    std::ptr::from_ref(object) as usize
}

/// The kept window view `view` (an address) was heard for. Read out before placing: placing moves
/// views, which posts the notification again.
fn owner(view: usize) -> Option<Retained<NSWindow>> {
    KEPT.with_borrow(|kept| kept.iter().find(|(_, views)| views.contains(&view)).and_then(|(window, _)| window.load()))
}

/// Whether window `window`'s lights are kept (not from going into full screen until it is left).
fn kept(window: &NSWindow) -> bool {
    KEPT.with_borrow(|kept| kept.iter().any(|(w, _)| w.load().is_some_and(|w| std::ptr::eq(&*w, window))))
}

/// Forgets window `window` (and any window gone) in [`KEPT`].
fn forget(window: &NSWindow) {
    KEPT.with_borrow_mut(|kept| kept.retain(|(w, _)| w.load().is_some_and(|w| !std::ptr::eq(&*w, window))));
}

fn full_screen(window: &NSWindow) -> bool {
    window.styleMask().contains(NSWindowStyleMask::FullScreen)
}

fn buttons(window: &NSWindow) -> Option<[Retained<NSButton>; 3]> {
    Some([
        window.standardWindowButton(NSWindowButton::CloseButton)?,
        window.standardWindowButton(NSWindowButton::MiniaturizeButton)?,
        window.standardWindowButton(NSWindowButton::ZoomButton)?,
    ])
}

/// The strip the buttons sit in (the title bar's container); its height sets how far down they go.
fn strip(close: &NSButton) -> Option<Retained<NSView>> {
    // SAFETY: a view's superview, read on the main thread.
    unsafe { close.superview()?.superview() }
}

/// The views whose moves put the lights back: the three buttons and their strip.
fn watched(window: &NSWindow) -> Vec<Retained<NSView>> {
    let Some([close, mini, zoom]) = buttons(window) else { return Vec::new() };
    let mut views: Vec<Retained<NSView>> = vec![Retained::into_super(Retained::into_super(close.clone()))];
    views.push(Retained::into_super(Retained::into_super(mini)));
    views.push(Retained::into_super(Retained::into_super(zoom)));
    views.extend(strip(&close));
    views
}

/// Places window `window`'s lights again (its resize) while they are kept: nothing from going into
/// full screen until it is left, the way out included.
pub fn place(window: &NSWindow) {
    if kept(window) {
        put(window);
    }
}

/// Puts window `window`'s lights where the 0.4.0 window had them; nothing in full screen.
fn put(window: &NSWindow) {
    if PLACING.get() || full_screen(window) {
        return;
    }
    let Some([close, mini, zoom]) = buttons(window) else { return };
    let Some(strip) = strip(&close) else { return };
    let pitch = match PITCH.get() {
        Some(pitch) => pitch,
        None => {
            let pitch = mini.frame().origin.x - close.frame().origin.x;
            PITCH.set(Some(pitch));
            pitch
        }
    };
    PLACING.set(true);
    let button_height = close.frame().size.height;
    let height = button_height + Y;
    let window_height = window.frame().size.height;
    let frame = strip.frame();
    if frame.size.height != height || frame.origin.y != window_height - height {
        strip.setFrame(NSRect::new(NSPoint::new(frame.origin.x, window_height - height), NSSize::new(frame.size.width, height)));
    }
    // Each button where the 0.4.0 window's was, set in the window's coordinates (from its bottom
    // left) and taken into its superview's: tao's taller strip alone held them down only until
    // AppKit laid the bar out again (a resize), which centres them in a bar of its own height.
    let width = close.frame().size.width;
    let bottom = window_height - CENTRE - button_height / 2.0;
    for (i, button) in [&close, &mini, &zoom].into_iter().enumerate() {
        // SAFETY: a view's superview, read on the main thread.
        let Some(superview) = (unsafe { button.superview() }) else { continue };
        let at = NSRect::new(NSPoint::new(X + i as f64 * pitch, bottom), NSSize::new(width, button_height));
        let want = superview.convertRect_fromView(at, None).origin;
        let origin = button.frame().origin;
        if origin.x != want.x || origin.y != want.y {
            button.setFrameOrigin(want);
        }
    }
    PLACING.set(false);
}

/// Places window `window`'s lights and keeps them there; again after full screen, where AppKit may
/// have made the buttons anew. Nothing in full screen (a window made there): leaving it keeps them.
pub fn keep(mtm: MainThreadMarker, window: &NSWindow) {
    if full_screen(window) {
        return;
    }
    put(window);
    let observer = observer(mtm);
    let center = NSNotificationCenter::defaultCenter();
    let views = watched(window);
    forget(window);
    KEPT.with_borrow_mut(|kept| kept.push((Weak::new(window), views.iter().map(|view| address(&**view)).collect())));
    for view in views {
        view.setPostsFrameChangedNotifications(true);
        let object: &AnyObject = &view;
        // SAFETY: the observer is ours and lives as long as the app; its `moved:` takes the
        // notification; the object is the view whose frame changes are wanted. Removed first, so
        // keeping a window twice does not hear each move twice.
        unsafe {
            center.removeObserver_name_object(&observer, Some(NSViewFrameDidChangeNotification), Some(object));
            center.addObserver_selector_name_object(&observer, sel!(moved:), Some(NSViewFrameDidChangeNotification), Some(object));
        }
    }
    if let Some([close, _, zoom]) = buttons(window) {
        let c = close.convertRect_toView(close.bounds(), None);
        let z = zoom.convertRect_toView(zoom.bounds(), None);
        let top = window.frame().size.height - (c.origin.y + c.size.height);
        log::info!("traffic lights at x {}..{}, {top}..{} from the top", c.origin.x, z.origin.x + z.size.width, top + c.size.height);
    }
}

/// Stops listening to window `window`'s buttons (it is closing, or going full screen).
pub fn release(mtm: MainThreadMarker, window: &NSWindow) {
    forget(window);
    let observer = observer(mtm);
    let center = NSNotificationCenter::defaultCenter();
    for view in watched(window) {
        let object: &AnyObject = &view;
        // SAFETY: as in `keep`.
        unsafe { center.removeObserver_name_object(&observer, Some(NSViewFrameDidChangeNotification), Some(object)) };
    }
}

#[cfg(test)]
mod tests {
    use objc2::runtime::{AnyObject, NSObject};
    use objc2_foundation::{NSNotification, NSString};

    use super::address;

    /// A view is kept by the address of its `&NSView` and found again by that of the notification's
    /// object (`moved:`): for the same object the two are one number, or no move is ever placed.
    #[test]
    fn a_notification_object_has_the_address_it_was_kept_by() {
        let object = NSObject::new();
        let any: &AnyObject = &object;
        let name = NSString::from_str("DeskfolkTrafficLightsTest");
        // SAFETY: any object will do; nobody observes this notification.
        let notification = unsafe { NSNotification::notificationWithName_object(&name, Some(any)) };
        let heard = notification.object().expect("the notification's object");
        assert_eq!(address(&*object), address(&*heard));
        let other = NSObject::new();
        assert_ne!(address(&*other), address(&*heard));
    }
}
