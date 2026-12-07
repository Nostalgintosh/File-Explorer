//! File operations, ported from `src/main/ops.js` with the same semantics:
//!
//! - A collision yields "name (2)", never an overwrite.
//! - Copy and move report byte progress and honour Cancel, removing the
//!   partial destination.
//! - Moving an item into the folder it is already in changes nothing.
//! - A folder can't be copied into itself; FIFOs and sockets are skipped
//!   instead of blocking a read forever.
//!
//! Trash is not here: it belongs to the platform layer (`native/platform`).

use serde::Serialize;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::errors::human_error;

/* ------------------------------------------------------------- naming */

/// Explorer's collision naming: `report.txt` → `report (2).txt` → `report (3).txt`.
/// A folder takes the suffix after its whole name, dots included.
pub fn unique_path(dir: &Path, name: &str, is_dir: bool) -> PathBuf {
    let dot = if is_dir { None } else { name.rfind('.').filter(|&i| i > 0) };
    let (stem, ext) = match dot {
        Some(i) => (&name[..i], &name[i..]),
        None => (name, ""),
    };
    let mut candidate = dir.join(name);
    let mut n = 2;
    while candidate.symlink_metadata().is_ok() {
        candidate = dir.join(format!("{stem} ({n}){ext}"));
        n += 1;
    }
    candidate
}

const ILLEGAL: &[char] = &['\\', '/', ':', '*', '?', '"', '<', '>', '|'];

/// The names Explorer refuses, so behaviour matches Windows.
pub fn validate_name(name: &str) -> Option<String> {
    if name.trim().is_empty() {
        return Some("Please type a file name.".into());
    }
    if name == "." || name == ".." {
        return Some("That name is reserved.".into());
    }
    if name.contains(ILLEGAL) {
        return Some(r#"A file name can’t contain any of the following characters:  \ / : * ? " < > |"#.into());
    }
    let stem = name.split('.').next().unwrap_or("").to_ascii_lowercase();
    let reserved = matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
        || ((stem.starts_with("com") || stem.starts_with("lpt"))
            && stem.len() == 4
            && matches!(stem.as_bytes()[3], b'1'..=b'9'));
    if reserved {
        return Some("That name is reserved by the system.".into());
    }
    if name.chars().count() > 255 {
        return Some("That file name is too long.".into());
    }
    None
}

/* ------------------------------------------------------ create/rename */

pub fn create_folder(parent: &Path, name: &str) -> Result<PathBuf, String> {
    if let Some(bad) = validate_name(name) {
        return Err(bad);
    }
    let target = unique_path(parent, name, true);
    fs::create_dir(&target).map_err(|e| human_error(&e, Some(parent)))?;
    Ok(target)
}

pub fn create_file(parent: &Path, name: &str, contents: &[u8]) -> Result<PathBuf, String> {
    if let Some(bad) = validate_name(name) {
        return Err(bad);
    }
    let target = unique_path(parent, name, false);
    fs::write(&target, contents).map_err(|e| human_error(&e, Some(parent)))?;
    Ok(target)
}

pub fn rename(from: &Path, new_name: &str) -> Result<PathBuf, String> {
    if let Some(bad) = validate_name(new_name) {
        return Err(bad);
    }
    let parent = from.parent().unwrap_or(Path::new("/"));
    let to = parent.join(new_name);
    if to == from {
        return Ok(to);
    }
    let case_only = to.to_string_lossy().to_lowercase() == from.to_string_lossy().to_lowercase();
    let result = if case_only {
        // A case-only rename on a case-insensitive volume needs two steps.
        let temp = parent.join(format!(
            ".{}.{}.tmp",
            from.file_name().unwrap_or_default().to_string_lossy(),
            std::process::id()
        ));
        fs::rename(from, &temp).and_then(|_| fs::rename(&temp, &to))
    } else if to.symlink_metadata().is_ok() {
        return Err(format!("There is already a file with the name \"{new_name}\" in this location."));
    } else {
        fs::rename(from, &to)
    };
    result.map_err(|e| human_error(&e, Some(from)))?;
    Ok(to)
}

/* ----------------------------------------------------------- transfer */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Copy,
    Move,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemResult {
    pub src: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Moved into the folder it was already in: nothing happened.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub unchanged: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferResult {
    pub ok: bool,
    pub results: Vec<ItemResult>,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct Progress<'a> {
    pub done: u64,
    pub total: u64,
    pub index: usize,
    pub count: usize,
    pub name: &'a str,
    pub finished: bool,
}

/// Total bytes and file count, so the dialog can show a real percentage.
fn measure(paths: &[PathBuf], cancel: &AtomicBool) -> (u64, usize) {
    let (mut bytes, mut count) = (0u64, 0usize);
    let mut stack: Vec<PathBuf> = paths.to_vec();
    while let Some(p) = stack.pop() {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let Ok(meta) = fs::symlink_metadata(&p) else { continue };
        if meta.is_dir() {
            if let Ok(rd) = fs::read_dir(&p) {
                stack.extend(rd.flatten().map(|d| d.path()));
            }
        } else {
            bytes += meta.len();
            count += 1;
        }
    }
    (bytes, count)
}

struct Copier<'a> {
    cancel: &'a AtomicBool,
    on_bytes: &'a mut dyn FnMut(u64),
}

#[derive(Debug)]
enum CopyError {
    Io(io::Error, PathBuf),
    Special(PathBuf),
    Cancelled,
}

impl Copier<'_> {
    fn tree(&mut self, from: &Path, to: &Path) -> Result<(), CopyError> {
        if self.cancel.load(Ordering::Relaxed) {
            return Err(CopyError::Cancelled);
        }
        let io = |e: io::Error| CopyError::Io(e, from.to_path_buf());
        let meta = fs::symlink_metadata(from).map_err(io)?;
        let ft = meta.file_type();
        if ft.is_symlink() {
            let target = fs::read_link(from).map_err(io)?;
            #[cfg(unix)]
            std::os::unix::fs::symlink(target, to).map_err(io)?;
            return Ok(());
        }
        if ft.is_dir() {
            fs::create_dir_all(to).map_err(io)?;
            for d in fs::read_dir(from).map_err(io)?.flatten() {
                self.tree(&d.path(), &to.join(d.file_name()))?;
            }
            let _ = fs::set_permissions(to, meta.permissions());
            return Ok(());
        }
        if !ft.is_file() {
            return Err(CopyError::Special(from.to_path_buf()));
        }
        self.file(from, to, &meta)
    }

    fn file(&mut self, from: &Path, to: &Path, meta: &fs::Metadata) -> Result<(), CopyError> {
        let io = |e: io::Error| CopyError::Io(e, from.to_path_buf());
        let mut src = fs::File::open(from).map_err(io)?;
        let mut dst = fs::File::create(to).map_err(|e| CopyError::Io(e, to.to_path_buf()))?;
        let mut buf = vec![0u8; 1 << 20];
        loop {
            if self.cancel.load(Ordering::Relaxed) {
                return Err(CopyError::Cancelled);
            }
            let n = src.read(&mut buf).map_err(io)?;
            if n == 0 {
                break;
            }
            dst.write_all(&buf[..n]).map_err(|e| CopyError::Io(e, to.to_path_buf()))?;
            (self.on_bytes)(n as u64);
        }
        drop(dst);
        let _ = fs::set_permissions(to, meta.permissions());
        if let (Ok(atime), Ok(mtime)) = (meta.accessed(), meta.modified()) {
            if let Ok(f) = fs::File::options().write(true).open(to) {
                let _ = f.set_times(fs::FileTimes::new().set_accessed(atime).set_modified(mtime));
            }
        }
        Ok(())
    }
}

/// Copy or move `sources` into `dest_dir`.
pub fn transfer(
    mode: Mode,
    sources: &[PathBuf],
    dest_dir: &Path,
    mut on_progress: impl FnMut(Progress),
    cancel: &AtomicBool,
) -> TransferResult {
    let (total, count) = measure(sources, cancel);
    let mut done = 0u64;
    let mut results = Vec::new();

    for (i, src) in sources.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let name = src.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let src_s = src.to_string_lossy().into_owned();
        let fail = |error: String| ItemResult { src: src_s.clone(), ok: false, path: None, error: Some(error), unchanged: false };

        let meta = match fs::symlink_metadata(src) {
            Ok(m) => m,
            Err(e) => {
                results.push(fail(human_error(&e, Some(src))));
                continue;
            }
        };
        let is_dir = meta.is_dir();

        if is_dir && (dest_dir == src || dest_dir.starts_with(src)) {
            results.push(fail(format!("You can’t copy \"{name}\" into itself.")));
            continue;
        }
        if mode == Mode::Move && src.parent() == Some(dest_dir) {
            results.push(ItemResult { src: src_s.clone(), ok: true, path: Some(src_s.clone()), error: None, unchanged: true });
            continue;
        }

        let dest = unique_path(dest_dir, &name, is_dir);
        if mode == Mode::Move {
            match fs::rename(src, &dest) {
                Ok(()) => {
                    done += if is_dir { 0 } else { meta.len() };
                    on_progress(Progress { done, total, index: i, count, name: &name, finished: false });
                    results.push(ItemResult { src: src_s, ok: true, path: Some(dest.to_string_lossy().into_owned()), error: None, unchanged: false });
                    continue;
                }
                // Cross-device: fall through to copy-then-delete.
                Err(e) if e.raw_os_error() == Some(18) => {}
                Err(e) => {
                    results.push(fail(human_error(&e, Some(src))));
                    continue;
                }
            }
        }

        let mut tick = |n: u64| {
            done += n;
            on_progress(Progress { done, total, index: i, count, name: &name, finished: false });
        };
        let outcome = Copier { cancel, on_bytes: &mut tick }.tree(src, &dest);
        match outcome {
            Ok(()) => {
                if mode == Mode::Move {
                    let _ = if is_dir { fs::remove_dir_all(src) } else { fs::remove_file(src) };
                }
                results.push(ItemResult { src: src_s, ok: true, path: Some(dest.to_string_lossy().into_owned()), error: None, unchanged: false });
            }
            Err(CopyError::Cancelled) => {
                remove_any(&dest);
                break;
            }
            Err(CopyError::Special(p)) => {
                remove_any(&dest);
                let n = p.file_name().unwrap_or_default().to_string_lossy();
                results.push(fail(format!("{n} is a special file and can’t be copied.")));
            }
            Err(CopyError::Io(e, p)) => {
                remove_any(&dest);
                results.push(fail(human_error(&e, Some(&p))));
            }
        }
    }

    on_progress(Progress { done, total, index: sources.len(), count, name: "", finished: true });
    let cancelled = cancel.load(Ordering::Relaxed);
    TransferResult { ok: results.iter().all(|r| r.ok) && !cancelled, results, cancelled }
}

fn remove_any(p: &Path) {
    match fs::symlink_metadata(p) {
        Ok(m) if m.is_dir() => drop(fs::remove_dir_all(p)),
        Ok(_) => drop(fs::remove_file(p)),
        Err(_) => {}
    }
}

/// Shift+Delete: permanent removal, no trash.
pub fn delete_permanently(paths: &[PathBuf]) -> Vec<ItemResult> {
    paths
        .iter()
        .map(|p| {
            let src = p.to_string_lossy().into_owned();
            let r = match fs::symlink_metadata(p) {
                Ok(m) if m.is_dir() => fs::remove_dir_all(p),
                Ok(_) => fs::remove_file(p),
                Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(e),
            };
            match r {
                Ok(()) => ItemResult { src: src.clone(), ok: true, path: Some(src), error: None, unchanged: false },
                Err(e) => ItemResult { src, ok: false, path: None, error: Some(human_error(&e, Some(p))), unchanged: false },
            }
        })
        .collect()
}

/// A symlink — the POSIX analogue of a Windows shortcut.
pub fn create_shortcut(target: &Path, dest_dir: &Path) -> Result<PathBuf, String> {
    let name = format!("{} - Shortcut", target.file_name().unwrap_or_default().to_string_lossy());
    let link = unique_path(dest_dir, &name, false);
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, &link).map_err(|e| human_error(&e, Some(target)))?;
    Ok(link)
}

/* ------------------------------------------------------ zip / extract */

fn run(cmd: &str, args: &[&str], cwd: Option<&Path>) -> Result<(), String> {
    let mut c = Command::new(cmd);
    c.args(args);
    if let Some(dir) = cwd {
        c.current_dir(dir);
    }
    let out = c.output().map_err(|e| format!("Couldn’t run {cmd}: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

/// "Compress to ZIP file". Items are stored relative to their own parent, so
/// a selection gathered from search results across folders still works.
pub fn compress(paths: &[PathBuf], dest_dir: &Path) -> Result<PathBuf, String> {
    let first = paths.first().ok_or("Nothing to compress.")?;
    let base = if paths.len() == 1 {
        let name = first.file_name().unwrap_or_default().to_string_lossy().into_owned();
        if first.is_dir() {
            name
        } else {
            match name.rfind('.') {
                Some(i) if i > 0 => name[..i].to_string(),
                _ => name,
            }
        }
    } else {
        dest_dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "Archive".into())
    };
    let out = unique_path(dest_dir, &format!("{base}.zip"), false);
    let out_s = out.to_string_lossy().into_owned();

    let mut groups: Vec<(PathBuf, Vec<String>)> = Vec::new();
    for p in paths {
        let parent = p.parent().unwrap_or(Path::new("/")).to_path_buf();
        let name = p.file_name().unwrap_or_default().to_string_lossy().into_owned();
        match groups.iter_mut().find(|(g, _)| *g == parent) {
            Some((_, names)) => names.push(name),
            None => groups.push((parent, vec![name])),
        }
    }
    for (parent, names) in &groups {
        let mut args: Vec<&str> = vec!["-r", "-q", "-y", &out_s, "--"];
        args.extend(names.iter().map(String::as_str));
        if let Err(e) = run("zip", &args, Some(parent)) {
            let _ = fs::remove_file(&out);
            return Err(format!("Couldn’t compress these items. {e}"));
        }
    }
    Ok(out)
}

/// "Extract All": unpack a .zip into a new folder named after it. An archive
/// that wraps everything in one folder of the same name isn't nested twice.
pub fn extract(archive: &Path, dest_dir: Option<&Path>) -> Result<PathBuf, String> {
    let file = archive.file_name().unwrap_or_default().to_string_lossy().into_owned();
    if !file.to_lowercase().ends_with(".zip") {
        return Err(format!("{file} isn’t a ZIP file."));
    }
    let stem = file[..file.len() - 4].to_string();
    let stem = if stem.is_empty() { "Extracted".to_string() } else { stem };
    let dest_dir = dest_dir.or(archive.parent()).unwrap_or(Path::new("/"));
    let target = unique_path(dest_dir, &stem, true);
    let fail = |msg: String| {
        let _ = fs::remove_dir_all(&target);
        Err(format!("Couldn’t extract {file}. {msg}"))
    };
    if let Err(e) = fs::create_dir_all(&target) {
        return fail(human_error(&e, Some(&target)));
    }
    let (a, t) = (archive.to_string_lossy(), target.to_string_lossy());
    let result = if cfg!(target_os = "macos") {
        run("ditto", &["-x", "-k", &a, &t], None)
    } else {
        run("unzip", &["-q", "-n", &a, "-d", &t], None)
    };
    if let Err(e) = result {
        return fail(e);
    }
    let _ = fs::remove_dir_all(target.join("__MACOSX"));
    let children: Vec<_> = fs::read_dir(&target).map(|r| r.flatten().collect()).unwrap_or_default();
    if children.len() == 1 && children[0].file_name().to_string_lossy() == stem && children[0].path().is_dir() {
        let temp = target.with_file_name(format!("{stem}.extracting-{}", std::process::id()));
        if fs::rename(children[0].path(), &temp).is_ok() {
            let _ = fs::remove_dir_all(&target);
            let _ = fs::rename(&temp, &target);
        }
    }
    Ok(target)
}
