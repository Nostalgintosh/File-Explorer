//! View choices that last between launches, and where the app keeps its data.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// ~/Library/Application Support/com.matthewcoto.fileexplorer. Home's
/// recents and favorites from the C# preview carry over on first launch.
pub fn data_dir() -> PathBuf {
    let support = crate::places::home_dir().join("Library/Application Support");
    let dir = support.join("com.matthewcoto.fileexplorer");
    if !dir.exists() {
        let _ = std::fs::create_dir_all(&dir);
        let old = support.join("File Explorer (Native Preview)/home.json");
        if old.is_file() {
            let _ = std::fs::copy(old, dir.join("home.json"));
        }
    }
    dir
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// "system", "light" or "dark".
    pub theme: String,
    /// "name", "dateModified", "type" or "size".
    pub sort_key: String,
    pub sort_ascending: bool,
    pub show_hidden: bool,
    pub preview_pane: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self { theme: "system".into(), sort_key: "name".into(), sort_ascending: true, show_hidden: false, preview_pane: false }
    }
}

impl Settings {
    fn file() -> PathBuf {
        data_dir().join("settings.json")
    }

    pub fn load() -> Self {
        std::fs::read(Self::file()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
    }

    /// Written to a temporary file and renamed, so a crash never leaves half a file.
    pub fn save(&self) {
        let file = Self::file();
        let tmp = file.with_extension("json.tmp");
        if let Ok(text) = serde_json::to_vec_pretty(self) {
            if std::fs::write(&tmp, text).is_ok() {
                let _ = std::fs::rename(&tmp, &file);
            }
        }
    }
}
