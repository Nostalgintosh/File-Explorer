//! Directory listing and metadata, ported from `src/main/fs-service.js`.
//!
//! Everything returns plain serialisable values because it all crosses the C
//! ABI as JSON. Times are epoch milliseconds. Anything that fails for a single
//! entry (a broken symlink, a permission-denied child) degrades to a partial
//! entry instead of failing the whole listing.

use serde::Serialize;
use std::fs::{self, Metadata};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use crate::errors::human_error;

/// A file entry as the front end sees it. Field names match the Electron
/// renderer's so both front ends read the same shape.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    /// Symlink — Windows calls these shortcuts.
    pub is_link: bool,
    pub hidden: bool,
    /// Bytes; 0 for folders.
    pub size: u64,
    pub mtime: f64,
    pub birthtime: f64,
    pub atime: f64,
    /// Lower-case extension without the dot; empty for folders.
    pub ext: String,
    /// Link target missing.
    pub broken: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    pub path: String,
    pub entries: Vec<Entry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// errno name (ENOENT, EPERM…) so the UI can offer the right remedy.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

fn millis(t: std::io::Result<SystemTime>) -> f64 {
    t.ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

/// Hidden means a leading dot, or macOS's UF_HIDDEN flag (`chflags hidden`).
fn is_hidden(name: &str, meta: Option<&Metadata>) -> bool {
    if name.starts_with('.') {
        return true;
    }
    #[cfg(target_os = "macos")]
    if let Some(meta) = meta {
        use std::os::macos::fs::MetadataExt;
        const UF_HIDDEN: u32 = 0x8000;
        if meta.st_flags() & UF_HIDDEN != 0 {
            return true;
        }
    }
    let _ = meta;
    false
}

pub fn ext_of(name: &str, is_dir: bool) -> String {
    if is_dir {
        return String::new();
    }
    match name.rfind('.') {
        Some(i) if i > 0 => name[i + 1..].to_lowercase(),
        _ => String::new(),
    }
}

/// Build an Entry from the link's own metadata and (for symlinks) the target's.
pub fn entry_for(path: &Path) -> Option<Entry> {
    let link = fs::symlink_metadata(path).ok()?;
    let is_link = link.file_type().is_symlink();
    let target = if is_link { fs::metadata(path).ok() } else { Some(link.clone()) };
    let meta = target.as_ref().unwrap_or(&link);
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned());
    let is_dir = meta.is_dir();

    Some(Entry {
        hidden: is_hidden(&name, Some(&link)),
        ext: ext_of(&name, is_dir),
        path: path.to_string_lossy().into_owned(),
        is_dir,
        is_link,
        size: if is_dir { 0 } else { meta.len() },
        mtime: millis(meta.modified()),
        birthtime: millis(meta.created()),
        atime: millis(meta.accessed()),
        broken: is_link && target.is_none(),
        name,
    })
}

/// List a directory.
pub fn read_directory(dir: &Path, show_hidden: bool) -> Listing {
    let path = dir.to_string_lossy().into_owned();
    let reader = match fs::read_dir(dir) {
        Ok(r) => r,
        Err(err) => {
            return Listing {
                error: Some(human_error(&err, Some(dir))),
                code: crate::errors::errno_name(&err).map(str::to_string),
                path,
                entries: Vec::new(),
            }
        }
    };
    let mut entries: Vec<Entry> = reader
        .filter_map(|d| d.ok())
        .filter_map(|d| entry_for(&d.path()))
        .filter(|e| show_hidden || !e.hidden)
        .collect();
    entries.sort_by(|a, b| natural_cmp(&a.name, &b.name));
    Listing { path, entries, error: None, code: None }
}

/// Explorer sorts "file 2" before "file 10". Compare digit runs as numbers,
/// everything else case-insensitively.
pub fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    let (mut x, mut y) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (x.peek().copied(), y.peek().copied()) {
            (None, None) => return a.cmp(b),
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(c), Some(d)) if c.is_ascii_digit() && d.is_ascii_digit() => {
                let take = |it: &mut std::iter::Peekable<std::str::Chars>| {
                    let mut s = String::new();
                    while let Some(&c) = it.peek() {
                        if !c.is_ascii_digit() {
                            break;
                        }
                        s.push(c);
                        it.next();
                    }
                    s
                };
                let (m, n) = (take(&mut x), take(&mut y));
                let (mt, nt) = (m.trim_start_matches('0'), n.trim_start_matches('0'));
                let ord = mt.len().cmp(&nt.len()).then_with(|| mt.cmp(nt));
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            (Some(c), Some(d)) => {
                let ord = c.to_lowercase().cmp(d.to_lowercase());
                if ord != Ordering::Equal {
                    return ord;
                }
                x.next();
                y.next();
            }
        }
    }
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderSize {
    pub bytes: u64,
    pub files: u64,
    pub folders: u64,
    /// Stopped at the deadline: the totals are a lower bound.
    pub truncated: bool,
    pub cancelled: bool,
}

/// Recursively total a folder. Unreadable subtrees are skipped, symlinks are
/// not followed, and the walk stops at `deadline` so `/` can't pin a core.
pub fn folder_size(root: &Path, deadline: std::time::Duration, cancel: &AtomicBool) -> FolderSize {
    let started = Instant::now();
    let mut out = FolderSize::default();
    let mut stack: Vec<PathBuf> = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        if cancel.load(Ordering::Relaxed) {
            out.cancelled = true;
            break;
        }
        if started.elapsed() > deadline {
            out.truncated = true;
            break;
        }
        let Ok(reader) = fs::read_dir(&dir) else { continue };
        for d in reader.flatten() {
            let Ok(ft) = d.file_type() else { continue };
            if ft.is_dir() {
                out.folders += 1;
                stack.push(d.path());
            } else if ft.is_file() {
                out.files += 1;
                out.bytes += d.metadata().map(|m| m.len()).unwrap_or(0);
            }
        }
    }
    out
}
