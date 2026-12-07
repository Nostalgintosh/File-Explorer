//! File Explorer as the Mac's file viewer.
//!
//! Two switches, the ones Path Finder and ForkLift flip:
//!
//! - `NSFileViewer` in the global domain names the app AppKit asks to reveal
//!   files. Every "Show in Finder" / "Reveal in Finder" in every app then comes
//!   here as a `misc/mvis` Apple Event (see [`crate::events`]).
//! - The LaunchServices handlers for `com.apple.mount-point` (disks and
//!   volumes) and `public.folder`, so opening them from another app arrives
//!   here as `aevt/odoc`. macOS 26 refuses `public.folder` (paramErr, -50) for
//!   every app but Finder; that refusal is expected and not reported as an error.
//!
//! Turning it off points both back at Finder. Finder itself keeps running
//! underneath: it still draws the desktop and owns the Trash.

use objc2::rc::Retained;
use objc2_foundation::NSString;
use std::ffi::c_void;
use std::process::Command;

pub const BUNDLE_ID: &str = "com.matthewcoto.fileexplorer";

/// This app's own bundle identifier (a dev build has its own), or [`BUNDLE_ID`].
pub fn own_bundle_id() -> String {
    objc2_foundation::NSBundle::mainBundle().bundleIdentifier().map(|s| s.to_string()).unwrap_or_else(|| BUNDLE_ID.to_string())
}
const FINDER: &str = "com.apple.finder";
const FOLDER_TYPES: [&str; 2] = ["public.folder", "com.apple.mount-point"];
const LS_ROLES_ALL: u32 = 0xFFFF_FFFF;

#[link(name = "CoreServices", kind = "framework")]
extern "C" {
    fn LSSetDefaultRoleHandlerForContentType(content_type: *const c_void, role: u32, bundle_id: *const c_void) -> i32;
    fn LSCopyDefaultRoleHandlerForContentType(content_type: *const c_void, role: u32) -> *const c_void;
    fn CFRelease(cf: *const c_void);
}

fn cf(s: &Retained<NSString>) -> *const c_void {
    Retained::as_ptr(s) as *const c_void
}

/// The app LaunchServices currently opens folders with.
pub fn folder_handler() -> Option<String> {
    let ty = NSString::from_str(FOLDER_TYPES[0]);
    let raw = unsafe { LSCopyDefaultRoleHandlerForContentType(cf(&ty), LS_ROLES_ALL) };
    if raw.is_null() {
        return None;
    }
    // CFString is toll-free bridged with NSString.
    let s = unsafe { &*(raw as *const NSString) }.to_string();
    unsafe { CFRelease(raw) };
    Some(s)
}

fn file_viewer_default() -> Option<String> {
    let out = Command::new("/usr/bin/defaults").args(["read", "-g", "NSFileViewer"]).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// Whether "Show in Finder" and opened folders currently come to `bundle_id`.
pub fn is_default_file_viewer(bundle_id: &str) -> bool {
    file_viewer_default().is_some_and(|v| v.eq_ignore_ascii_case(bundle_id))
}

/// Make `bundle_id` the file viewer and folder handler, or hand both back to Finder.
pub fn set_default_file_viewer(bundle_id: &str, enable: bool) -> Result<(), String> {
    let target = if enable { bundle_id } else { FINDER };
    let status = if enable {
        Command::new("/usr/bin/defaults").args(["write", "-g", "NSFileViewer", "-string", bundle_id]).status()
    } else {
        Command::new("/usr/bin/defaults").args(["delete", "-g", "NSFileViewer"]).status()
    };
    match status {
        Ok(s) if s.success() || !enable => {}
        Ok(_) | Err(_) => return Err("Couldn’t change the default file viewer.".into()),
    }
    let id = NSString::from_str(target);
    for name in FOLDER_TYPES {
        let ty = NSString::from_str(name);
        let err = unsafe { LSSetDefaultRoleHandlerForContentType(cf(&ty), LS_ROLES_ALL, cf(&id)) };
        // -50: the system keeps `public.folder` for Finder (see the module docs).
        if err != 0 && !(err == -50 && name == "public.folder") {
            return Err(format!("LaunchServices refused the change for {name} (error {err})."));
        }
    }
    Ok(())
}
