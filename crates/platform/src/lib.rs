//! File Explorer's macOS layer, in Rust.
//!
//! Everything the core can't do with `std` alone: the Recycle Bin (with Put
//! Back), Finder's own icons, Quick Look thumbnails, opening files with their
//! default app, LaunchServices registration as the default file viewer, and the
//! Apple Events other apps send a file viewer ("Show in Finder", open a folder).
//!
//! Folders other apps open in Finder are caught and brought over too (see
//! the `catcher` module), with the user's Accessibility permission.
//!
//! Finder stays in the picture only as a helper: [`show_in_finder`] is the one
//! call that hands a location to Finder itself.

#![cfg(target_os = "macos")]

mod catcher;
mod events;
mod image;
mod viewer;

pub use catcher::{accessibility_allowed, let_finder_windows_through, stop_watching_finder, take_new_finder_windows, watch_finder_windows};
pub use events::{install_event_handlers, reinstall_event_handlers, ViewerRequest};
pub use image::{finder_icon, thumbnail, Rgba};
pub use viewer::{folder_handler, is_default_file_viewer, own_bundle_id, set_default_file_viewer, BUNDLE_ID};

use objc2_app_kit::NSWorkspace;
use objc2_foundation::{NSFileManager, NSString, NSURL};
use std::path::{Path, PathBuf};
use std::process::Command;

fn url_for(path: &Path) -> objc2::rc::Retained<NSURL> {
    NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()))
}

/// Move an item to the Recycle Bin. `trashItemAtURL` records where it came
/// from, so Finder's Put Back still works.
pub fn trash(path: &Path) -> Result<(), String> {
    let url = url_for(path);
    let fm = NSFileManager::defaultManager();
    fm.trashItemAtURL_resultingItemURL_error(&url, None)
        .map_err(|e| e.localizedDescription().to_string())
}

/// Open a file (or an app, or a package) the way a double-click in Finder does.
pub fn open(path: &Path) -> Result<(), String> {
    if !path.exists() {
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "This item".into());
        return Err(format!("{name} isn't accessible. It may have been moved or deleted."));
    }
    let url = url_for(path);
    let ws = NSWorkspace::sharedWorkspace();
    if ws.URLForApplicationToOpenURL(&url).is_none() {
        return Err("There’s no app set to open this kind of file.".into());
    }
    if ws.openURL(&url) {
        Ok(())
    } else {
        Err("The file couldn’t be opened.".into())
    }
}

fn run_open(args: &[&std::ffi::OsStr], failure: &str) -> Result<(), String> {
    match Command::new("/usr/bin/open").args(args).output() {
        Ok(out) if out.status.success() => Ok(()),
        Ok(out) => {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            Err(if err.is_empty() { failure.to_string() } else { format!("{failure} {err}") })
        }
        Err(e) => Err(format!("{failure} {e}")),
    }
}

/// Open a Terminal window in `dir`.
pub fn open_terminal(dir: &Path) -> Result<(), String> {
    run_open(&["-a".as_ref(), "Terminal".as_ref(), dir.as_os_str()], "Couldn’t open Terminal.")
}

/// Hand a location to Finder itself: the folder, or a file's folder. This is
/// the escape hatch for what only Finder does (AirDrop, Get Info, tags).
pub fn show_in_finder(path: &Path) -> Result<(), String> {
    // Not to be caught and brought back (see `catcher`).
    let_finder_windows_through(std::time::Duration::from_secs(3));
    let target = if path.is_dir() { path.to_path_buf() } else { path.parent().map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from("/")) };
    run_open(&["-b".as_ref(), "com.apple.finder".as_ref(), target.as_os_str()], "Couldn’t open Finder.")
}

/// Quick Look the items in the system preview window (Finder's Space bar).
pub fn quick_look(paths: &[PathBuf]) -> Result<(), String> {
    use std::process::Stdio;
    if paths.is_empty() {
        return Ok(());
    }
    let mut child = Command::new("/usr/bin/qlmanage")
        .arg("-p")
        .args(paths)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Couldn’t open Quick Look.".to_string())?;
    // Reap it when the preview window closes.
    std::thread::spawn(move || child.wait());
    Ok(())
}

/// The user's Recycle Bin folder.
pub fn trash_dir() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/")).join(".Trash")
}
