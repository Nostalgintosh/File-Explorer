//! errno → the sentence Explorer would show. Mirrors `humanError` in
//! `src/main/fs-service.js` so both front ends word failures the same way.

use std::io;
use std::path::Path;

pub fn errno_name(err: &io::Error) -> Option<&'static str> {
    Some(match err.raw_os_error()? {
        1 => "EPERM",
        2 => "ENOENT",
        13 => "EACCES",
        16 => "EBUSY",
        17 => "EEXIST",
        18 => "EXDEV",
        20 => "ENOTDIR",
        21 => "EISDIR",
        23 => "ENFILE",
        24 => "EMFILE",
        28 => "ENOSPC",
        66 => "ENOTEMPTY",
        _ => return None,
    })
}

pub fn human_error(err: &io::Error, target: Option<&Path>) -> String {
    let name = target
        .and_then(|t| t.file_name().map(|n| n.to_string_lossy().into_owned()))
        .or_else(|| target.map(|t| t.to_string_lossy().into_owned()))
        .unwrap_or_else(|| "this item".into());
    match errno_name(err) {
        Some("ENOENT") => format!("{name} isn't accessible. It may have been moved or deleted."),
        Some("EACCES") | Some("EPERM") => format!("You don't currently have permission to access {name}."),
        Some("ENOTDIR") => format!("{name} is not a folder."),
        Some("EBUSY") => format!("{name} is in use by another program."),
        Some("ENOSPC") => "There is not enough space on the disk.".into(),
        Some("EEXIST") => format!("{name} already exists in this location."),
        Some("EISDIR") => format!("{name} is a folder."),
        Some("EMFILE") | Some("ENFILE") => "Too many files are open. Close some windows and try again.".into(),
        _ => err.to_string(),
    }
}
