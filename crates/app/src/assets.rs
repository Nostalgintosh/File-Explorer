//! Glyphs (glyphs.js, as data/glyphs.json) and the Windows 11 icon pack
//! (assets/icons, picked by data/icon-map.json, fileicons.js's tables).

use crate::format;
use crate::Glyph;
use fe_core::list::Entry;
use serde::Deserialize;
use slint::{Image, Rgba8Pixel, SharedPixelBuffer};
use std::cell::RefCell;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

#[derive(Deserialize)]
struct GlyphData {
    outline: String,
    fill: String,
    stroke: f32,
}

#[derive(Deserialize)]
struct IconMap {
    folders: HashMap<String, String>,
    extensions: HashMap<String, String>,
    names: HashMap<String, String>,
}

fn glyph_table() -> &'static HashMap<String, GlyphData> {
    static T: OnceLock<HashMap<String, GlyphData>> = OnceLock::new();
    T.get_or_init(|| serde_json::from_str(include_str!("../data/glyphs.json")).expect("glyphs.json"))
}

fn icon_map() -> &'static IconMap {
    static T: OnceLock<IconMap> = OnceLock::new();
    T.get_or_init(|| serde_json::from_str(include_str!("../data/icon-map.json")).expect("icon-map.json"))
}

/// A glyph by its glyphs.js name; an empty glyph if there's no such name.
pub fn glyph(name: &str) -> Glyph {
    match glyph_table().get(name) {
        Some(g) => Glyph { outline: g.outline.clone().into(), fill: g.fill.clone().into(), stroke: g.stroke },
        None => Glyph::default(),
    }
}

#[cfg(test)]
pub fn glyph_names() -> impl Iterator<Item = &'static String> {
    glyph_table().keys()
}

/// Where the icon pack lives: inside the app bundle, or the checkout's assets/icons.
fn icon_root() -> &'static Path {
    static ROOT: OnceLock<PathBuf> = OnceLock::new();
    ROOT.get_or_init(|| {
        if let Ok(exe) = std::env::current_exe() {
            if let Some(contents) = exe.parent().and_then(Path::parent) {
                let bundled = contents.join("Resources/icons");
                if bundled.is_dir() {
                    return bundled;
                }
            }
        }
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../assets/icons")
    })
}

thread_local! {
    static CACHE: RefCell<HashMap<String, Image>> = RefCell::new(HashMap::new());
}

fn load(id: String) -> Image {
    CACHE.with(|c| {
        if let Some(hit) = c.borrow().get(&id) {
            return hit.clone();
        }
        // A bad or missing icon must never stop a folder from listing.
        let image = Image::load_from_path(&icon_root().join(&id)).unwrap_or_default();
        c.borrow_mut().insert(id, image.clone());
        image
    })
}

/// The 32px tier, for lists: "folders/folder", "files/image"…
pub fn icon(key: &str) -> Image {
    load(format!("{key}.32.png"))
}

/// The 256px tier, for the preview pane and Home's empty states.
pub fn large(key: &str) -> Image {
    let image = load(format!("{key}.png"));
    if image.size().width == 0 {
        icon(key)
    } else {
        image
    }
}

/// The pack path for an entry: special folder names, whole file names, then
/// extensions, with a sensible default for each kind.
pub fn key_for(e: &Entry) -> String {
    let lower = e.name.to_lowercase();
    let map = icon_map();
    if e.is_dir {
        if format::is_app(e) {
            return "files/windowprogram".into();
        }
        return map.folders.get(&lower).cloned().unwrap_or_else(|| "folders/folder".into());
    }
    map.names
        .get(&lower)
        .or_else(|| map.extensions.get(&e.ext))
        .cloned()
        .unwrap_or_else(|| "files/generic".into())
}

pub fn for_entry(e: &Entry) -> Image {
    icon(&key_for(e))
}

/// Premultiplied pixels from the platform layer as a Slint image.
#[cfg(target_os = "macos")]
pub fn from_rgba(px: &fe_platform::Rgba) -> Image {
    let buffer = SharedPixelBuffer::<Rgba8Pixel>::clone_from_slice(&px.pixels, px.width, px.height);
    Image::from_rgba8_premultiplied(buffer)
}

/// The icon Finder shows for `path` (an app's own icon), cached.
pub fn finder_icon(path: &Path, px: u32) -> Option<Image> {
    let id = format!("finder:{}@{px}", path.display());
    if let Some(hit) = CACHE.with(|c| c.borrow().get(&id).cloned()) {
        return (hit.size().width > 0).then_some(hit);
    }
    #[cfg(target_os = "macos")]
    let image = fe_platform::finder_icon(path, px).map(|p| from_rgba(&p));
    #[cfg(not(target_os = "macos"))]
    let image: Option<Image> = None;
    CACHE.with(|c| c.borrow_mut().insert(id, image.clone().unwrap_or_default()));
    image
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(name: &str, is_dir: bool) -> Entry {
        Entry {
            name: name.into(),
            path: format!("/tmp/{name}"),
            is_dir,
            is_link: false,
            hidden: false,
            size: 0,
            mtime: 0.0,
            birthtime: 0.0,
            atime: 0.0,
            ext: fe_core::list::ext_of(name, is_dir),
            broken: false,
        }
    }

    #[test]
    fn every_glyph_parses_and_icons_resolve() {
        assert!(glyph_names().count() > 60);
        assert!(!glyph("back").outline.is_empty());
        assert_eq!(key_for(&entry("Downloads", true)), "folders/downloads");
        assert_eq!(key_for(&entry("Safari.app", true)), "files/windowprogram");
        assert_eq!(key_for(&entry("notes.txt", false)), "files/text");
    }
}
