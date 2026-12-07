//! The navigation pane: Home, the user's folders, cloud drives, Applications,
//! the startup disk and the Recycle Bin.

use crate::assets;
use slint::Image;
use std::path::{Path, PathBuf};

pub const HOME: &str = "explorer://home";

#[derive(Clone)]
pub struct Place {
    pub name: String,
    pub path: String,
    pub icon: Image,
    pub separator: bool,
}

fn place(name: &str, path: impl Into<String>, icon: Image) -> Place {
    Place { name: name.into(), path: path.into(), icon, separator: false }
}

fn separator() -> Place {
    Place { name: String::new(), path: String::new(), icon: Image::default(), separator: true }
}

pub fn home_dir() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"))
}

pub fn trash_dir() -> PathBuf {
    #[cfg(target_os = "macos")]
    return fe_platform::trash_dir();
    #[cfg(not(target_os = "macos"))]
    home_dir().join(".local/share/Trash/files")
}

fn trash_has_items() -> bool {
    std::fs::read_dir(trash_dir()).map(|mut d| d.any(|e| e.is_ok_and(|e| e.file_name() != ".DS_Store"))).unwrap_or(false)
}

/// The provider's own app icon, or the pack's cloud folder.
fn cloud_icon(folder_name: &str) -> Image {
    let provider = folder_name.split('-').next().unwrap_or("");
    let apps: &[&str] = match provider {
        "iCloud" => &[
            "/System/Library/PrivateFrameworks/CloudDocs.framework/PlugIns/com.apple.CloudDocs.iCloudDriveFileProvider.appex",
            "/System/Library/PrivateFrameworks/CloudDocs.framework/PlugIns/com.apple.CloudDocs.iCloudDriveFileProviderManaged.appex",
        ],
        "GoogleDrive" => &["/Applications/Google Drive.app", "/Applications/Backup and Sync from Google.app"],
        "ProtonDrive" => &["/Applications/Proton Drive.app"],
        "OneDrive" => &["/Applications/OneDrive.app"],
        "Dropbox" => &["/Applications/Dropbox.app"],
        "Box" => &["/Applications/Box.app"],
        _ => &[],
    };
    for app in apps {
        if Path::new(app).is_dir() {
            if let Some(icon) = assets::finder_icon(Path::new(app), 32) {
                return icon;
            }
        }
    }
    assets::icon("folders/onedrive")
}

/// "(11-1-26 16:58)" style suffix a provider adds to a dated duplicate.
fn paren_suffix(raw: &str) -> Option<&str> {
    let t = raw.trim_end();
    if !t.ends_with(')') {
        return None;
    }
    let open = t.rfind('(')?;
    Some(&t[open + 1..t.len() - 1])
}

pub fn places() -> Vec<Place> {
    let home = home_dir();
    let at = |name: &str| home.join(name).to_string_lossy().into_owned();
    let mut list = vec![
        place("Home", HOME, assets::icon("folders/explorer")),
        separator(),
        place(&home.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "Home".into()), home.to_string_lossy(), assets::icon("folders/user")),
        place("Desktop", at("Desktop"), assets::icon("folders/desktop")),
        place("Downloads", at("Downloads"), assets::icon("folders/downloads")),
        place("Documents", at("Documents"), assets::icon("folders/documents")),
        place("Pictures", at("Pictures"), assets::icon("folders/pictures")),
        place("Music", at("Music"), assets::icon("folders/music")),
        place("Videos", at("Movies"), assets::icon("folders/videos")),
        separator(),
    ];

    // Cloud drives live in ~/Library/CloudStorage as "<Provider>-<account>".
    let mut cloud: Vec<(String, String, PathBuf)> = Vec::new();
    if let Ok(dir) = std::fs::read_dir(home.join("Library/CloudStorage")) {
        let mut dirs: Vec<PathBuf> = dir.flatten().map(|d| d.path()).filter(|p| p.is_dir()).collect();
        dirs.sort();
        for path in dirs {
            let raw = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            let provider = raw.split('-').next().unwrap_or("").to_string();
            let label = match provider.as_str() {
                "GoogleDrive" => "Google Drive".to_string(),
                "ProtonDrive" => "Proton Drive".to_string(),
                other => other.to_string(),
            };
            cloud.push((label, raw, path));
        }
    }
    // Several folders can share a provider (two accounts, or a dated
    // duplicate): tell them apart by the "(…)" suffix, or else the account.
    for (label, raw, path) in &cloud {
        let siblings: Vec<_> = cloud.iter().filter(|c| &c.0 == label).collect();
        let mut name = label.clone();
        if siblings.len() > 1 {
            if let Some(suffix) = paren_suffix(raw) {
                name = format!("{label} ({suffix})");
            } else if siblings.iter().any(|o| &o.1 != raw && paren_suffix(&o.1).is_none()) {
                let account = raw.split_once('-').map(|x| x.1).unwrap_or(raw);
                let account = account.strip_suffix("-folder").unwrap_or(account);
                name = format!("{label} ({account})");
            }
        }
        list.push(place(&name, path.to_string_lossy(), cloud_icon(raw)));
    }
    let icloud = home.join("Library/Mobile Documents/com~apple~CloudDocs");
    if icloud.is_dir() {
        list.push(place("iCloud Drive", icloud.to_string_lossy(), cloud_icon("iCloud")));
    }
    list.push(place("Applications", "/Applications", assets::icon("folders/options")));
    list.push(place("Macintosh HD", "/", assets::icon("devices/drives/windows")));
    list.push(separator());
    let bin = if trash_has_items() { "objects/recyclebinfull" } else { "objects/recyclebinempty" };
    list.push(place("Recycle Bin", trash_dir().to_string_lossy(), assets::icon(bin)));
    list
}
