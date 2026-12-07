//! Apple Events a file viewer receives.
//!
//! - `aevt/odoc`: open these items (a folder double-clicked elsewhere, `open -a`).
//! - `misc/mvis`: make these items visible, AppKit's "reveal in file viewer",
//!   sent here once File Explorer is the `NSFileViewer`.
//!
//! Install before the event loop starts, so the event that launched the app is
//! caught too.

use objc2::rc::Retained;
use objc2::runtime::NSObject;
use objc2::{define_class, msg_send, sel, AnyThread};
use objc2_foundation::{NSAppleEventDescriptor, NSAppleEventManager};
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

        #[unsafe(method(handleReveal:withReply:))]
        fn handle_reveal(&self, event: &NSAppleEventDescriptor, _reply: &NSAppleEventDescriptor) {
            if let Some(sink) = SINK.get() {
                sink(ViewerRequest::Reveal(paths(event)));
            }
        }
    }
);

/// Route open and reveal requests to `sink`. Call once, on the main thread.
pub fn install_event_handlers(sink: impl Fn(ViewerRequest) + Send + Sync + 'static) {
    if SINK.set(Box::new(sink)).is_err() {
        return;
    }
    let handler: Retained<Handler> = unsafe { msg_send![Handler::alloc(), init] };
    let manager = NSAppleEventManager::sharedAppleEventManager();
    unsafe {
        manager.setEventHandler_andSelector_forEventClass_andEventID(
            &handler,
            sel!(handleOpen:withReply:),
            four(b"aevt"),
            four(b"odoc"),
        );
        manager.setEventHandler_andSelector_forEventClass_andEventID(
            &handler,
            sel!(handleReveal:withReply:),
            four(b"misc"),
            four(b"mvis"),
        );
    }
    // The manager doesn't retain its handlers.
    std::mem::forget(handler);
}
