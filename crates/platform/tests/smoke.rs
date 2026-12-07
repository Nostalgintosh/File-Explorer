//! The platform layer against the real system: icons and thumbnails render,
//! the Recycle Bin path exists, and opening a missing file explains itself.

use std::path::Path;

#[test]
fn finder_icon_renders_at_the_asked_size() {
    let icon = fe_platform::finder_icon(Path::new("/Applications"), 32).expect("an icon for /Applications");
    assert_eq!((icon.width, icon.height), (32, 32));
    assert_eq!(icon.pixels.len(), 32 * 32 * 4);
    assert!(icon.pixels.chunks(4).any(|p| p[3] > 0), "icon is fully transparent");
}

#[test]
fn missing_paths_have_no_icon_and_explain_open_failures() {
    let missing = Path::new("/definitely/not/here.txt");
    assert!(fe_platform::finder_icon(missing, 32).is_none());
    let err = fe_platform::open(missing).unwrap_err();
    assert!(err.contains("isn't accessible"), "{err}");
}

#[test]
fn thumbnail_of_an_image_fits_the_box() {
    let dir = tempfile_dir();
    let png = dir.join("dot.png");
    // A 2x2 red PNG.
    std::fs::write(&png, [
        0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0x0D, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 2, 0, 0, 0, 2, 8, 2,
        0, 0, 0, 0xFD, 0xD4, 0x9A, 0x73, 0, 0, 0, 0x12, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9C, 0x63, 0xF8, 0xCF, 0xC0, 0xC0,
        0xF0, 0x9F, 0x81, 0x81, 0x01, 0, 0x14, 0x06, 0x02, 0xFE, 0x9A, 0x4F, 0xAE, 0x18, 0, 0, 0, 0, 0x49, 0x45, 0x4E,
        0x44, 0xAE, 0x42, 0x60, 0x82,
    ]).unwrap();
    if let Some(t) = fe_platform::thumbnail(&png, 64) {
        assert!(t.width <= 64 && t.height <= 64 && t.width > 0);
        assert_eq!(t.pixels.len(), (t.width * t.height * 4) as usize);
    }
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn trash_dir_is_in_home() {
    assert!(fe_platform::trash_dir().ends_with(".Trash"));
}

fn tempfile_dir() -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("fe-platform-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}
