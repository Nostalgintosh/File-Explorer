//! The C ABI. Declared for C, C++ and C# callers in `include/fe_core.h`.
//!
//! Conventions:
//! - Every string in or out is NUL-terminated UTF-8.
//! - Every `char*` returned is JSON, owned by the caller, and must be released
//!   with `fe_string_free`. NULL is never returned.
//! - Failures come back as `{"ok":false,"error":"…"}`; nothing panics across
//!   the boundary (panics are caught and reported the same way).
//! - Long operations take a cancel token from `fe_cancel_token_new`.

use std::collections::HashMap;
use std::ffi::{c_char, c_void, CStr, CString};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};

use crate::{list, ops, store};

/* ------------------------------------------------------------ helpers */

fn out(value: Value) -> *mut c_char {
    let text = serde_json::to_string(&value).unwrap_or_else(|_| r#"{"ok":false,"error":"encoding failed"}"#.into());
    // JSON never contains a raw NUL, so this can't fail; fall back anyway.
    CString::new(text).unwrap_or_default().into_raw()
}

fn ok_with<T: Serialize>(fields: T) -> *mut c_char {
    let mut v = serde_json::to_value(fields).unwrap_or(Value::Null);
    match v.as_object_mut() {
        Some(map) => {
            map.insert("ok".into(), Value::Bool(true));
            out(v)
        }
        None => out(json!({ "ok": true, "value": v })),
    }
}

fn err(message: impl Into<String>) -> *mut c_char {
    out(json!({ "ok": false, "error": message.into() }))
}

/// Borrow a C string as UTF-8, or explain why not.
unsafe fn arg<'a>(p: *const c_char, what: &str) -> Result<&'a str, String> {
    if p.is_null() {
        return Err(format!("{what} is missing."));
    }
    CStr::from_ptr(p).to_str().map_err(|_| format!("{what} isn't valid UTF-8."))
}

unsafe fn paths_arg(p: *const c_char) -> Result<Vec<PathBuf>, String> {
    let text = arg(p, "paths")?;
    let list: Vec<String> = serde_json::from_str(text).map_err(|e| format!("paths must be a JSON array of strings: {e}"))?;
    Ok(list.into_iter().map(PathBuf::from).collect())
}

/// Run `f`, turning a bad argument or a panic into an `{"ok":false}` result.
fn guard(f: impl FnOnce() -> Result<*mut c_char, String>) -> *mut c_char {
    match catch_unwind(AssertUnwindSafe(f)) {
        Ok(Ok(p)) => p,
        Ok(Err(message)) => err(message),
        Err(_) => err("An internal error occurred in the file core."),
    }
}

/* ------------------------------------------------------ cancel tokens */

fn tokens() -> &'static Mutex<HashMap<u64, Arc<AtomicBool>>> {
    static TOKENS: OnceLock<Mutex<HashMap<u64, Arc<AtomicBool>>>> = OnceLock::new();
    TOKENS.get_or_init(Default::default)
}
static NEXT_TOKEN: AtomicU64 = AtomicU64::new(1);

fn flag(token: u64) -> Arc<AtomicBool> {
    tokens().lock().unwrap().get(&token).cloned().unwrap_or_else(|| Arc::new(AtomicBool::new(false)))
}

#[no_mangle]
pub extern "C" fn fe_cancel_token_new() -> u64 {
    let id = NEXT_TOKEN.fetch_add(1, Ordering::Relaxed);
    tokens().lock().unwrap().insert(id, Arc::new(AtomicBool::new(false)));
    id
}

#[no_mangle]
pub extern "C" fn fe_cancel(token: u64) {
    if let Some(f) = tokens().lock().unwrap().get(&token) {
        f.store(true, Ordering::Relaxed);
    }
}

#[no_mangle]
pub extern "C" fn fe_cancel_token_free(token: u64) {
    tokens().lock().unwrap().remove(&token);
}

/* ------------------------------------------------------------- basics */

#[no_mangle]
pub extern "C" fn fe_version() -> *const c_char {
    concat!(env!("CARGO_PKG_VERSION"), "\0").as_ptr().cast()
}

/// # Safety
/// `s` must be a pointer returned by this library, or NULL.
#[no_mangle]
pub unsafe extern "C" fn fe_string_free(s: *mut c_char) {
    if !s.is_null() {
        drop(CString::from_raw(s));
    }
}

/* ------------------------------------------------------------ reading */

/// `{"ok":true,"path":…,"entries":[…]}` or `{"ok":false,"error":…,"code":…}`.
///
/// # Safety
/// `dir` must be a valid C string.
#[no_mangle]
pub unsafe extern "C" fn fe_list_dir(dir: *const c_char, show_hidden: bool) -> *mut c_char {
    guard(|| {
        let listing = list::read_directory(Path::new(arg(dir, "folder")?), show_hidden);
        let failed = listing.error.is_some();
        let mut v = serde_json::to_value(listing).map_err(|e| e.to_string())?;
        v["ok"] = Value::Bool(!failed);
        Ok(out(v))
    })
}

/// # Safety
/// `target` must be a valid C string.
#[no_mangle]
pub unsafe extern "C" fn fe_stat(target: *const c_char) -> *mut c_char {
    guard(|| {
        let p = Path::new(arg(target, "path")?);
        match list::entry_for(p) {
            Some(entry) => Ok(ok_with(json!({ "entry": entry }))),
            None => Ok(err(format!("{} isn't accessible. It may have been moved or deleted.", p.display()))),
        }
    })
}

/// # Safety
/// `target` must be a valid C string.
#[no_mangle]
pub unsafe extern "C" fn fe_folder_size(target: *const c_char, cancel_token: u64) -> *mut c_char {
    guard(|| {
        let p = Path::new(arg(target, "folder")?);
        Ok(ok_with(list::folder_size(p, Duration::from_secs(15), &flag(cancel_token))))
    })
}

/* ------------------------------------------------------------ writing */

fn path_result(r: Result<PathBuf, String>) -> *mut c_char {
    match r {
        Ok(p) => ok_with(json!({ "path": p.to_string_lossy() })),
        Err(e) => err(e),
    }
}

/// # Safety
/// Arguments must be valid C strings.
#[no_mangle]
pub unsafe extern "C" fn fe_create_folder(parent: *const c_char, name: *const c_char) -> *mut c_char {
    guard(|| Ok(path_result(ops::create_folder(Path::new(arg(parent, "folder")?), arg(name, "name")?))))
}

/// # Safety
/// Arguments must be valid C strings.
#[no_mangle]
pub unsafe extern "C" fn fe_create_file(parent: *const c_char, name: *const c_char) -> *mut c_char {
    guard(|| Ok(path_result(ops::create_file(Path::new(arg(parent, "folder")?), arg(name, "name")?, b""))))
}

/// # Safety
/// Arguments must be valid C strings.
#[no_mangle]
pub unsafe extern "C" fn fe_rename(from: *const c_char, new_name: *const c_char) -> *mut c_char {
    guard(|| Ok(path_result(ops::rename(Path::new(arg(from, "path")?), arg(new_name, "name")?))))
}

/// # Safety
/// Arguments must be valid C strings.
#[no_mangle]
pub unsafe extern "C" fn fe_create_shortcut(target: *const c_char, dest_dir: *const c_char) -> *mut c_char {
    guard(|| Ok(path_result(ops::create_shortcut(Path::new(arg(target, "path")?), Path::new(arg(dest_dir, "folder")?)))))
}

/// `paths_json` is a JSON array of path strings.
///
/// # Safety
/// Arguments must be valid C strings.
#[no_mangle]
pub unsafe extern "C" fn fe_delete_permanently(paths_json: *const c_char) -> *mut c_char {
    guard(|| {
        let results = ops::delete_permanently(&paths_arg(paths_json)?);
        let all = results.iter().all(|r| r.ok);
        Ok(out(json!({ "ok": all, "results": results })))
    })
}

/// # Safety
/// Arguments must be valid C strings.
#[no_mangle]
pub unsafe extern "C" fn fe_compress(paths_json: *const c_char, dest_dir: *const c_char) -> *mut c_char {
    guard(|| Ok(path_result(ops::compress(&paths_arg(paths_json)?, Path::new(arg(dest_dir, "folder")?)))))
}

/// `dest_dir` may be NULL to extract next to the archive.
///
/// # Safety
/// `archive` must be a valid C string; `dest_dir` a valid C string or NULL.
#[no_mangle]
pub unsafe extern "C" fn fe_extract(archive: *const c_char, dest_dir: *const c_char) -> *mut c_char {
    guard(|| {
        let dest = if dest_dir.is_null() { None } else { Some(Path::new(arg(dest_dir, "folder")?)) };
        Ok(path_result(ops::extract(Path::new(arg(archive, "archive")?), dest)))
    })
}

/// Progress callback: bytes done, bytes total, item index, item count, the
/// current item's name, whether this is the final call, and the caller's context.
pub type ProgressFn = extern "C" fn(u64, u64, u32, u32, *const c_char, bool, *mut c_void);

/// Copy (`mode` 0) or move (`mode` 1) `paths_json` into `dest_dir`. Blocks
/// until done; call it from a worker thread. `progress` may be NULL. Progress
/// is throttled to at most one call every 80 ms, plus the final one.
///
/// # Safety
/// Strings must be valid; `progress`, if given, must be safe to call from
/// this thread with `context`.
#[no_mangle]
pub unsafe extern "C" fn fe_transfer(
    mode: u32,
    paths_json: *const c_char,
    dest_dir: *const c_char,
    progress: Option<ProgressFn>,
    context: *mut c_void,
    cancel_token: u64,
) -> *mut c_char {
    guard(|| {
        let mode = if mode == 1 { ops::Mode::Move } else { ops::Mode::Copy };
        let sources = paths_arg(paths_json)?;
        let dest = PathBuf::from(arg(dest_dir, "destination")?);
        let cancel = flag(cancel_token);
        let mut last = std::time::Instant::now() - Duration::from_secs(1);
        let result = ops::transfer(
            mode,
            &sources,
            &dest,
            |p| {
                let Some(cb) = progress else { return };
                if !p.finished && last.elapsed() < Duration::from_millis(80) {
                    return;
                }
                last = std::time::Instant::now();
                let name = CString::new(p.name).unwrap_or_default();
                cb(p.done, p.total, p.index as u32, p.count as u32, name.as_ptr(), p.finished, context);
            },
            &cancel,
        );
        Ok(out(serde_json::to_value(result).map_err(|e| e.to_string())?))
    })
}

/// Explorer's collision-free name for `name` inside `dir`, as a JSON
/// `{"ok":true,"path":…}`. Used by the front end to preview a paste.
///
/// # Safety
/// Arguments must be valid C strings.
#[no_mangle]
pub unsafe extern "C" fn fe_unique_path(dir: *const c_char, name: *const c_char, is_dir: bool) -> *mut c_char {
    guard(|| Ok(path_result(Ok(ops::unique_path(Path::new(arg(dir, "folder")?), arg(name, "name")?, is_dir)))))
}

/// `null` when `name` is acceptable, otherwise the reason as a JSON string.
///
/// # Safety
/// `name` must be a valid C string.
#[no_mangle]
pub unsafe extern "C" fn fe_validate_name(name: *const c_char) -> *mut c_char {
    guard(|| Ok(out(json!(ops::validate_name(arg(name, "name")?)))))
}

/* --------------------------------------------------------------- Home */

/// `{"ok":true,"entries":[HomeEntry…]}`: files this app opened, then recently
/// modified files from `home`'s Desktop, Documents, Downloads and Pictures.
///
/// # Safety
/// `store_dir` and `home` must be valid C strings.
#[no_mangle]
pub unsafe extern "C" fn fe_home_recents(store_dir: *const c_char, home: *const c_char, limit: u32) -> *mut c_char {
    guard(|| {
        let entries = store::recent_files(Path::new(arg(store_dir, "store folder")?), Path::new(arg(home, "home folder")?), limit as usize);
        Ok(ok_with(json!({ "entries": entries })))
    })
}

/// `{"ok":true,"entries":[HomeEntry…]}`, in the order they were added.
///
/// # Safety
/// `store_dir` must be a valid C string.
#[no_mangle]
pub unsafe extern "C" fn fe_home_favorites(store_dir: *const c_char) -> *mut c_char {
    guard(|| Ok(ok_with(json!({ "entries": store::favorite_files(Path::new(arg(store_dir, "store folder")?)) }))))
}

/// Record that `path` was opened (`action` "opened") or edited ("edited"). `{"ok"}`.
///
/// # Safety
/// All arguments must be valid C strings.
#[no_mangle]
pub unsafe extern "C" fn fe_home_push_recent(store_dir: *const c_char, path: *const c_char, action: *const c_char) -> *mut c_char {
    guard(|| {
        store::push_recent(Path::new(arg(store_dir, "store folder")?), arg(path, "path")?, arg(action, "action")?)?;
        Ok(ok_with(json!({})))
    })
}

/// `{"ok","favorite"}`: whether `path` is a favorite now.
///
/// # Safety
/// `store_dir` and `path` must be valid C strings.
#[no_mangle]
pub unsafe extern "C" fn fe_home_toggle_favorite(store_dir: *const c_char, path: *const c_char) -> *mut c_char {
    guard(|| {
        let favorite = store::toggle_favorite(Path::new(arg(store_dir, "store folder")?), arg(path, "path")?)?;
        Ok(ok_with(json!({ "favorite": favorite })))
    })
}

/// `{"ok","favorite"}`.
///
/// # Safety
/// `store_dir` and `path` must be valid C strings.
#[no_mangle]
pub unsafe extern "C" fn fe_home_is_favorite(store_dir: *const c_char, path: *const c_char) -> *mut c_char {
    guard(|| {
        let favorite = store::is_favorite(Path::new(arg(store_dir, "store folder")?), arg(path, "path")?);
        Ok(ok_with(json!({ "favorite": favorite })))
    })
}

/// Forget every recent; favorites stay. `{"ok"}`.
///
/// # Safety
/// `store_dir` must be a valid C string.
#[no_mangle]
pub unsafe extern "C" fn fe_home_clear_recents(store_dir: *const c_char) -> *mut c_char {
    guard(|| {
        store::clear_recents(Path::new(arg(store_dir, "store folder")?))?;
        Ok(ok_with(json!({})))
    })
}
