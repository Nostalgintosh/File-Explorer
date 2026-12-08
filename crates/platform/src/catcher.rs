//! Catching the Finder windows other apps open.
//!
//! Apps that reveal a file through AppKit (Brave, Photoshop, Illustrator,
//! `open -R`) already come to File Explorer once it is the `NSFileViewer`.
//! Apps that open a *folder* (Maya, Blender, scripts, `open ~/Folder`, a
//! folder double-clicked on the desktop) always get Finder: LaunchServices
//! refuses to give `public.folder` to anyone else.
//!
//! So while File Explorer is the file browser, it watches Finder through the
//! Accessibility API. When Finder opens a window, File Explorer asks Finder
//! (by Apple Event) which folder it shows, closes it, and opens that folder
//! itself. Finder windows that are already open are left alone, and so are:
//!
//! - windows opened while Option is held, to keep one in Finder on purpose;
//! - windows File Explorer opened itself ("Show in Finder");
//! - places that aren't folders (AirDrop, Recents, Network) and the Trash.
//!
//! Everything here runs on the main thread.

use objc2::rc::{autoreleasepool, Allocated, Retained};
use objc2::runtime::{AnyClass, AnyObject};
use objc2::msg_send;
use objc2_app_kit::NSRunningApplication;
use objc2_foundation::{NSAppleEventDescriptor, NSString};
use std::cell::{Cell, RefCell};
use std::collections::HashSet;
use std::ffi::c_void;
use std::path::PathBuf;
use std::time::{Duration, Instant};

type Ref = *mut c_void;
type CFStringRef = *const c_void;
type Callback = extern "C" fn(Ref, Ref, CFStringRef, *mut c_void);

#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> bool;
    fn AXIsProcessTrustedWithOptions(options: *const c_void) -> bool;
    static kAXTrustedCheckOptionPrompt: CFStringRef;
    fn AXUIElementCreateApplication(pid: i32) -> Ref;
    fn AXObserverCreate(pid: i32, callback: Callback, out: *mut Ref) -> i32;
    fn AXObserverAddNotification(observer: Ref, element: Ref, name: CFStringRef, refcon: *mut c_void) -> i32;
    fn AXObserverGetRunLoopSource(observer: Ref) -> Ref;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRunLoopGetMain() -> Ref;
    fn CFRunLoopAddSource(run_loop: Ref, source: Ref, mode: CFStringRef);
    fn CFRunLoopRemoveSource(run_loop: Ref, source: Ref, mode: CFStringRef);
    static kCFRunLoopCommonModes: CFStringRef;
    fn CFRelease(cf: *const c_void);
}

const FINDER: &str = "com.apple.finder";
const OPTION_KEY: usize = 1 << 19;

struct Watch {
    pid: i32,
    observer: Ref,
    element: Ref,
}

impl Drop for Watch {
    fn drop(&mut self) {
        unsafe {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(self.observer), kCFRunLoopCommonModes);
            CFRelease(self.observer);
            CFRelease(self.element);
        }
    }
}

thread_local! {
    static WATCH: RefCell<Option<Watch>> = const { RefCell::new(None) };
    static NOTIFY: RefCell<Option<Box<dyn Fn()>>> = const { RefCell::new(None) };
    /// Finder windows seen already, by Finder's window id.
    static KNOWN: RefCell<HashSet<i64>> = RefCell::new(HashSet::new());
    /// New Finder windows until then stay in Finder.
    static PASS_UNTIL: Cell<Option<Instant>> = const { Cell::new(None) };
}

/// Whether File Explorer may use Accessibility. With `prompt`, macOS shows
/// its "would like to control this computer" alert and adds File Explorer to
/// the list in Privacy & Security, switched off, for the user to turn on.
pub fn accessibility_allowed(prompt: bool) -> bool {
    if !prompt {
        return unsafe { AXIsProcessTrusted() };
    }
    autoreleasepool(|_| unsafe {
        let (Some(dict), Some(number)) = (AnyClass::get(c"NSDictionary"), AnyClass::get(c"NSNumber")) else {
            return AXIsProcessTrusted();
        };
        let yes: *mut AnyObject = msg_send![number, numberWithBool: true];
        let key = kAXTrustedCheckOptionPrompt as *const AnyObject;
        let options: *mut AnyObject = msg_send![dict, dictionaryWithObject: yes, forKey: key];
        AXIsProcessTrustedWithOptions(options as *const c_void)
    })
}

fn finder_pid() -> Option<i32> {
    let apps = NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(FINDER));
    apps.iter().map(|a| a.processIdentifier()).find(|&pid| pid > 0)
}

fn option_held() -> bool {
    let Some(event) = AnyClass::get(c"NSEvent") else { return false };
    let flags: usize = unsafe { msg_send![event, modifierFlags] };
    flags & OPTION_KEY != 0
}

extern "C" fn window_created(_observer: Ref, _element: Ref, _name: CFStringRef, _refcon: *mut c_void) {
    if option_held() {
        let_finder_windows_through(Duration::from_secs(2));
    }
    NOTIFY.with(|n| {
        if let Some(notify) = n.borrow().as_ref() {
            notify();
        }
    });
}

/// Watch Finder for new windows and call `notify` when one opens; then call
/// [`take_new_finder_windows`]. Safe to call repeatedly (it follows Finder
/// when it relaunches). Returns false while Accessibility isn't allowed.
pub fn watch_finder_windows(notify: impl Fn() + 'static) -> bool {
    if !accessibility_allowed(false) {
        stop_watching_finder();
        return false;
    }
    let Some(pid) = finder_pid() else {
        stop_watching_finder();
        return true;
    };
    if WATCH.with(|w| w.borrow().as_ref().is_some_and(|w| w.pid == pid)) {
        return true;
    }
    stop_watching_finder();
    NOTIFY.with(|n| *n.borrow_mut() = Some(Box::new(notify)));
    unsafe {
        let element = AXUIElementCreateApplication(pid);
        let mut observer: Ref = std::ptr::null_mut();
        if element.is_null() || AXObserverCreate(pid, window_created, &mut observer) != 0 || observer.is_null() {
            if !element.is_null() {
                CFRelease(element);
            }
            return false;
        }
        let name = NSString::from_str("AXWindowCreated");
        let err = AXObserverAddNotification(observer, element, Retained::as_ptr(&name) as CFStringRef, std::ptr::null_mut());
        CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), kCFRunLoopCommonModes);
        WATCH.with(|w| *w.borrow_mut() = Some(Watch { pid, observer, element }));
        if err != 0 {
            // Finder not ready yet (just relaunched): try again next time.
            stop_watching_finder();
            return true;
        }
    }
    // Leave the windows already open alone.
    if let Ok(windows) = finder_windows() {
        KNOWN.with(|k| *k.borrow_mut() = windows.into_iter().map(|(id, _)| id).collect());
    }
    true
}

pub fn stop_watching_finder() {
    WATCH.with(|w| w.borrow_mut().take());
}

/// The next Finder windows (for `for_how_long`) stay in Finder.
pub fn let_finder_windows_through(for_how_long: Duration) {
    PASS_UNTIL.with(|p| p.set(Some(Instant::now() + for_how_long)));
}

fn passing_through() -> bool {
    PASS_UNTIL.with(|p| p.get().is_some_and(|t| Instant::now() < t))
}

fn run_script(source: &str) -> Result<String, String> {
    autoreleasepool(|_| unsafe {
        let class = AnyClass::get(c"NSAppleScript").ok_or("AppleScript isn’t available.")?;
        let script: Allocated<AnyObject> = msg_send![class, alloc];
        let script: Option<Retained<AnyObject>> = msg_send![script, initWithSource: &*NSString::from_str(source)];
        let script = script.ok_or("The Finder script didn’t compile.")?;
        let mut error: *mut AnyObject = std::ptr::null_mut();
        let result: Option<Retained<NSAppleEventDescriptor>> = msg_send![&*script, executeAndReturnError: &mut error];
        match result {
            Some(d) => Ok(d.stringValue().map(|s| s.to_string()).unwrap_or_default()),
            None => {
                let mut number = 0i32;
                if !error.is_null() {
                    let key = NSString::from_str("NSAppleScriptErrorNumber");
                    let value: *mut AnyObject = msg_send![error, objectForKey: &*key];
                    if !value.is_null() {
                        number = msg_send![value, intValue];
                    }
                }
                Err(if number == -1743 {
                    "File Explorer isn’t allowed to control Finder. Turn it on in System Settings ▸ Privacy & Security ▸ Automation.".into()
                } else {
                    format!("Finder didn’t answer (error {number}).")
                })
            }
        }
    })
}

/// Finder's open windows: (window id, folder path, or "" for other places).
fn finder_windows() -> Result<Vec<(i64, String)>, String> {
    let out = run_script(
        // Text is put together outside Finder's tell: Finder itself can't
        // coerce numbers or tabs (error -1731).
        r#"set out to ""
tell application id "com.apple.finder" to set ws to every Finder window
repeat with w in ws
	tell application id "com.apple.finder" to set i to id of w
	set p to ""
	try
		tell application id "com.apple.finder" to set p to POSIX path of (target of w as alias)
	end try
	set out to out & (i as text) & tab & p & linefeed
end repeat
return out"#,
    )?;
    Ok(out
        .lines()
        .filter_map(|line| {
            let (id, path) = line.split_once('\t')?;
            Some((id.trim().parse().ok()?, path.to_string()))
        })
        .collect())
}

/// Close the Finder windows opened since last time and return the folders
/// they showed, for File Explorer to open instead.
pub fn take_new_finder_windows() -> Result<Vec<PathBuf>, String> {
    let windows = finder_windows()?;
    let pass = passing_through();
    let trash = crate::trash_dir();
    let mut take = Vec::new();
    KNOWN.with(|k| {
        let mut known = k.borrow_mut();
        for (id, path) in &windows {
            if known.insert(*id) && !pass && !path.is_empty() {
                let dir = PathBuf::from(path);
                if dir.is_dir() && dir != trash {
                    take.push((*id, dir));
                }
            }
        }
        // Forget closed windows.
        known.retain(|id| windows.iter().any(|(w, _)| w == id));
    });
    if take.is_empty() {
        return Ok(vec![]);
    }
    let closes: String = take.iter().map(|(id, _)| format!("\ttry\n\t\tclose Finder window id {id}\n\tend try\n")).collect();
    run_script(&format!("tell application id \"com.apple.finder\"\n{closes}end tell"))?;
    Ok(take.into_iter().map(|(_, dir)| dir).collect())
}
