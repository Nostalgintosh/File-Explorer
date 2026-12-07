//! Apple Events a file viewer receives.
//!
//! - `aevt/odoc`: open these items (a folder double-clicked elsewhere, `open -a`).
//! - `misc/mvis`: make these items visible, AppKit's "reveal in file viewer",
//!   sent here once File Explorer is the `NSFileViewer`.
//!
//! AppKit installs its own `odoc` handler while the app finishes launching,
//! which would answer "cannot open files in this format". So the handlers are
//! registered again on `NSApplicationWillFinishLaunchingNotification` (where
//! Apple says custom handlers belong, before the launch event is delivered)
//! and once more by [`reinstall_event_handlers`] after the event loop starts.

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, NSObject};
use objc2::{define_class, msg_send, sel, AnyThread};
use objc2_foundation::{NSAppleEventDescriptor, NSAppleEventManager, NSString};
use std::path::PathBuf;
use std::sync::OnceLock;

#[derive(Debug, Clone)]
pub enum ViewerRequest {
    /// Open these folders (or the folders of these files).
    Open(Vec<PathBuf>),
    /// Show these items selected in their folder.
    Reveal(Vec<PathBuf>),
}

type Sink = Box<dyn Fn(ViewerRequest) + Send + Sync>;
static SINK: OnceLock<Sink> = OnceLock::new();

/// The handler object, leaked on purpose: the manager doesn't retain it.
struct Shared(&'static Handler);
// Only touched on the main thread; the pointer itself is immutable.
unsafe impl Send for Shared {}
unsafe impl Sync for Shared {}
static HANDLER: OnceLock<Shared> = OnceLock::new();

const fn four(code: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*code)
}

const DIRECT_OBJECT: u32 = four(b"----");

fn paths(event: &NSAppleEventDescriptor) -> Vec<PathBuf> {
    let Some(list) = event.paramDescriptorForKeyword(DIRECT_OBJECT) else { return vec![] };
    let mut out = Vec::new();
    let mut push = |d: &NSAppleEventDescriptor| {
        if let Some(path) = d.fileURLValue().and_then(|u| u.path()) {
            out.push(PathBuf::from(path.to_string()));
        }
    };
    let count = list.numberOfItems();
    if count == 0 {
        push(&list);
    }
    for i in 1..=count {
        if let Some(item) = list.descriptorAtIndex(i) {
            push(&item);
        }
    }
    out
}

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "FEViewerEventHandler"]
    struct Handler;

    impl Handler {
        #[unsafe(method(handleOpen:withReply:))]
        fn handle_open(&self, event: &NSAppleEventDescriptor, _reply: &NSAppleEventDescriptor) {
            if let Some(sink) = SINK.get() {
                sink(ViewerRequest::Open(paths(event)));
            }
        }

        #[unsafe(method(willFinishLaunching:))]
        fn will_finish_launching(&self, _note: &AnyObject) {
            register(self);
        }

        #[unsafe(method(handleReveal:withReply:))]
        fn handle_reveal(&self, event: &NSAppleEventDescriptor, _reply: &NSAppleEventDescriptor) {
            if let Some(sink) = SINK.get() {
                sink(ViewerRequest::Reveal(paths(event)));
            }
        }
    }
);

fn register(handler: &Handler) {
    let manager = NSAppleEventManager::sharedAppleEventManager();
    unsafe {
        manager.setEventHandler_andSelector_forEventClass_andEventID(
            handler,
            sel!(handleOpen:withReply:),
            four(b"aevt"),
            four(b"odoc"),
        );
        manager.setEventHandler_andSelector_forEventClass_andEventID(
            handler,
            sel!(handleReveal:withReply:),
            four(b"misc"),
            four(b"mvis"),
        );
    }
}

/// Route open and reveal requests to `sink`. Call once, on the main thread,
/// before the event loop starts.
pub fn install_event_handlers(sink: impl Fn(ViewerRequest) + Send + Sync + 'static) {
    if SINK.set(Box::new(sink)).is_err() {
        return;
    }
    let handler: Retained<Handler> = unsafe { msg_send![Handler::alloc(), init] };
    let handler: &'static Handler = Box::leak(Box::new(handler));
    let _ = HANDLER.set(Shared(handler));
    register(handler);
    if let Some(center) = AnyClass::get(c"NSNotificationCenter") {
        let name = NSString::from_str("NSApplicationWillFinishLaunchingNotification");
        unsafe {
            let center: *mut AnyObject = msg_send![center, defaultCenter];
            let _: () = msg_send![center, addObserver: handler, selector: sel!(willFinishLaunching:), name: &*name, object: std::ptr::null::<AnyObject>()];
        }
    }
}

/// Register the handlers again, over any AppKit installed while launching.
/// Call from the event loop once it is running.
pub fn reinstall_event_handlers() {
    if let Some(Shared(handler)) = HANDLER.get() {
        register(handler);
    }
}
