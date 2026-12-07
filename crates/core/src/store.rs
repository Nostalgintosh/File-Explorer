//! Recents and favorites for the Home page, ported from `src/main/store.js`
//! and the Home half of `src/main/shell-service.js`.
//!
//! State lives in `<store dir>/home.json`; the front end picks the folder (on
//! macOS, the app's Application Support folder). Writes go to a temporary file
//! that is renamed over the old one, so a crash never leaves half a file, and a
//! missing or unreadable file just means an empty Home.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::list::{entry_for, Entry};

const FILE_NAME: &str = "home.json";
/// As in the Electron store: enough history to fill Home, small enough to stay fast.
pub const MAX_RECENTS: usize = 60;
/// The folders Home tops itself up from, so it looks alive on first launch.
const HARVEST_DIRS: [&str; 4] = ["Desktop", "Documents", "Downloads", "Pictures"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recent {
    pub path: String,
    /// Epoch milliseconds.
    pub at: f64,
    /// "opened" or "edited".
    pub action: String,
    #[serde(default)]
    pub is_dir: bool,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct State {
    pub recents: Vec<Recent>,
    pub favorites: Vec<String>,
}

/// An entry as Home lists it: the usual entry plus what you last did with it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeEntry {
    #[serde(flatten)]
    pub entry: Entry,
    /// "You opened this", "You edited this", "You favorited this".
    pub activity: String,
    /// When it was last used: when this app opened it, otherwise the file's own atime.
    pub accessed: f64,
}

/// One lock for every read-modify-write, so two windows can't lose an update.
static LOCK: Mutex<()> = Mutex::new(());

fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}

fn file(dir: &Path) -> PathBuf {
    dir.join(FILE_NAME)
}

pub fn load(dir: &Path) -> State {
    fs::read(file(dir)).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

fn save(dir: &Path, state: &State) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
    let text = serde_json::to_vec_pretty(state).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!(".{FILE_NAME}.{}.tmp", std::process::id()));
    fs::write(&tmp, text).map_err(|e| format!("Couldn't save Home: {e}"))?;
    fs::rename(&tmp, file(dir)).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Couldn't save Home: {e}")
    })
}

fn update<T>(dir: &Path, f: impl FnOnce(&mut State) -> T) -> Result<T, String> {
    let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut state = load(dir);
    let result = f(&mut state);
    save(dir, &state)?;
    Ok(result)
}

/// Record that `path` was opened (or edited), newest first, one row per path.
pub fn push_recent(dir: &Path, path: &str, action: &str) -> Result<(), String> {
    let is_dir = Path::new(path).is_dir();
    let action = if action == "edited" { "edited" } else { "opened" };
    update(dir, |s| {
        s.recents.retain(|r| r.path != path);
        s.recents.insert(0, Recent { path: path.to_owned(), at: now_ms(), action: action.to_owned(), is_dir });
        s.recents.truncate(MAX_RECENTS);
    })
}

/// Add `path` to favorites, or take it off. Returns whether it is now a favorite.
pub fn toggle_favorite(dir: &Path, path: &str) -> Result<bool, String> {
    update(dir, |s| {
        if let Some(i) = s.favorites.iter().position(|p| p == path) {
            s.favorites.remove(i);
            false
        } else {
            s.favorites.push(path.to_owned());
            true
        }
    })
}

pub fn is_favorite(dir: &Path, path: &str) -> bool {
    load(dir).favorites.iter().any(|p| p == path)
}

/// Forget every recent (favorites stay).
pub fn clear_recents(dir: &Path) -> Result<(), String> {
    update(dir, |s| s.recents.clear())
}

/// Home's Recent list: files this app opened, newest first, topped up with the
/// most recently modified files in the user's own folders. Gone files drop out.
pub fn recent_files(dir: &Path, home: &Path, limit: usize) -> Vec<HomeEntry> {
    let state = load(dir);
    let mut out: Vec<HomeEntry> = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for r in state.recents.iter().filter(|r| !r.is_dir) {
        if out.len() >= limit {
            break;
        }
        if let Some(entry) = entry_for(Path::new(&r.path)).filter(|e| !e.is_dir) {
            seen.insert(r.path.clone());
            let activity = if r.action == "edited" { "You edited this" } else { "You opened this" };
            out.push(HomeEntry { entry, activity: activity.into(), accessed: r.at });
        }
    }

    let mut harvested: Vec<Entry> = Vec::new();
    for name in HARVEST_DIRS {
        let Ok(read) = fs::read_dir(home.join(name)) else { continue };
        for child in read.flatten() {
            let file_name = child.file_name();
            let file_name = file_name.to_string_lossy();
            if file_name.starts_with('.') || !child.file_type().map(|t| t.is_file()).unwrap_or(false) {
                continue;
            }
            let path = child.path();
            if seen.contains(path.to_string_lossy().as_ref()) {
                continue;
            }
            if let Some(entry) = entry_for(&path).filter(|e| !e.hidden) {
                harvested.push(entry);
            }
        }
    }
    harvested.sort_by(|a, b| b.mtime.total_cmp(&a.mtime));
    for entry in harvested.into_iter().take(limit.saturating_sub(out.len())) {
        let accessed = entry.atime.max(entry.mtime);
        out.push(HomeEntry { entry, activity: "You edited this".into(), accessed });
    }
    out
}

/// Home's Favorites list, in the order they were added. Gone items drop out.
pub fn favorite_files(dir: &Path) -> Vec<HomeEntry> {
    load(dir)
        .favorites
        .iter()
        .filter_map(|p| entry_for(Path::new(p)))
        .map(|entry| {
            let accessed = entry.atime;
            HomeEntry { entry, activity: "You favorited this".into(), accessed }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread::sleep;
    use std::time::Duration;

    fn touch(p: &Path, text: &str) {
        fs::write(p, text).unwrap();
    }

    #[test]
    fn empty_store_reads_as_empty() {
        let dir = tempfile::tempdir().unwrap();
        let s = load(dir.path());
        assert!(s.recents.is_empty() && s.favorites.is_empty());
        assert!(favorite_files(dir.path()).is_empty());
    }

    #[test]
    fn corrupt_store_reads_as_empty_and_is_replaced() {
        let dir = tempfile::tempdir().unwrap();
        touch(&dir.path().join(FILE_NAME), "{not json");
        assert!(load(dir.path()).favorites.is_empty());
        assert!(toggle_favorite(dir.path(), "/tmp").unwrap());
        assert_eq!(load(dir.path()).favorites, vec!["/tmp".to_string()]);
    }

    #[test]
    fn recents_are_newest_first_unique_and_capped() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..(MAX_RECENTS + 5) {
            push_recent(dir.path(), &format!("/x/{i}"), "opened").unwrap();
        }
        push_recent(dir.path(), "/x/3", "edited").unwrap();
        let s = load(dir.path());
        assert_eq!(s.recents.len(), MAX_RECENTS);
        assert_eq!(s.recents[0].path, "/x/3");
        assert_eq!(s.recents[0].action, "edited");
        assert_eq!(s.recents.iter().filter(|r| r.path == "/x/3").count(), 1);
    }

    #[test]
    fn favorites_toggle() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("a.txt");
        touch(&target, "a");
        let p = target.to_string_lossy();
        assert!(toggle_favorite(dir.path(), &p).unwrap());
        assert!(is_favorite(dir.path(), &p));
        let favs = favorite_files(dir.path());
        assert_eq!(favs.len(), 1);
        assert_eq!(favs[0].activity, "You favorited this");
        assert!(!toggle_favorite(dir.path(), &p).unwrap());
        assert!(!is_favorite(dir.path(), &p));
    }

    #[test]
    fn recent_files_blends_own_and_harvested() {
        let store = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let docs = home.path().join("Documents");
        fs::create_dir(&docs).unwrap();
        touch(&docs.join("old.txt"), "o");
        sleep(Duration::from_millis(20));
        touch(&docs.join("new.txt"), "n");
        touch(&docs.join(".hidden"), "h");
        fs::create_dir(docs.join("folder")).unwrap();
        let opened = home.path().join("opened.md");
        touch(&opened, "x");
        push_recent(store.path(), &opened.to_string_lossy(), "opened").unwrap();
        push_recent(store.path(), "/does/not/exist", "opened").unwrap();
        push_recent(store.path(), &docs.to_string_lossy(), "opened").unwrap(); // folders aren't listed

        let list = recent_files(store.path(), home.path(), 10);
        let names: Vec<_> = list.iter().map(|e| e.entry.name.as_str()).collect();
        assert_eq!(names, ["opened.md", "new.txt", "old.txt"]);
        assert_eq!(list[0].activity, "You opened this");
        assert_eq!(list[1].activity, "You edited this");

        assert_eq!(recent_files(store.path(), home.path(), 2).len(), 2);
    }

    #[test]
    fn clear_recents_keeps_favorites() {
        let dir = tempfile::tempdir().unwrap();
        push_recent(dir.path(), "/a", "opened").unwrap();
        toggle_favorite(dir.path(), "/b").unwrap();
        clear_recents(dir.path()).unwrap();
        let s = load(dir.path());
        assert!(s.recents.is_empty());
        assert_eq!(s.favorites, vec!["/b".to_string()]);
    }
}
