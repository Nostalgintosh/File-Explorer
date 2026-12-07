//! Port of `test/ops.test.mjs`: the same cases against the Rust core, so both
//! implementations are held to one behaviour. Plus C ABI checks.

use std::ffi::{CStr, CString};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;

use fe_core::{ffi, list, ops};

fn sandbox() -> tempfile::TempDir {
    tempfile::Builder::new().prefix("fe-core-").tempdir().unwrap()
}
fn write(p: &Path, text: &[u8]) {
    fs::create_dir_all(p.parent().unwrap()).unwrap();
    fs::write(p, text).unwrap();
}
fn names(dir: &Path) -> Vec<String> {
    let mut v: Vec<_> = fs::read_dir(dir).unwrap().map(|d| d.unwrap().file_name().to_string_lossy().into_owned()).collect();
    v.sort();
    v
}
fn no_cancel() -> AtomicBool {
    AtomicBool::new(false)
}

/* ------------------------------------------------------------- naming */

#[test]
fn unique_path_uses_explorer_collision_naming() {
    let t = sandbox();
    let d = t.path();
    assert_eq!(ops::unique_path(d, "report.txt", false), d.join("report.txt"));
    write(&d.join("report.txt"), b"x");
    assert_eq!(ops::unique_path(d, "report.txt", false), d.join("report (2).txt"));
    write(&d.join("report (2).txt"), b"x");
    assert_eq!(ops::unique_path(d, "report.txt", false), d.join("report (3).txt"));
}

#[test]
fn unique_path_puts_suffix_after_whole_folder_name() {
    let t = sandbox();
    fs::create_dir(t.path().join("v1.2 assets")).unwrap();
    assert_eq!(ops::unique_path(t.path(), "v1.2 assets", true), t.path().join("v1.2 assets (2)"));
}

#[test]
fn validate_name_refuses_what_explorer_refuses() {
    for bad in ["", "   ", "a/b", "what?", "CON", "com1.txt", "..", &"x".repeat(256)] {
        assert!(ops::validate_name(bad).is_some(), "should refuse {bad:?}");
    }
    assert_eq!(ops::validate_name("Quarterly report (final).docx"), None);
    assert_eq!(ops::validate_name("console.log"), None);
}

/* ------------------------------------------------------ create/rename */

#[test]
fn create_folder_and_file_avoid_collisions() {
    let t = sandbox();
    let a = ops::create_folder(t.path(), "New folder").unwrap();
    let b = ops::create_folder(t.path(), "New folder").unwrap();
    assert_eq!(a.file_name().unwrap(), "New folder");
    assert_eq!(b.file_name().unwrap(), "New folder (2)");
    let f = ops::create_file(t.path(), "notes.txt", b"hi").unwrap();
    assert_eq!(fs::read_to_string(f).unwrap(), "hi");
}

#[test]
fn rename_refuses_to_overwrite_and_allows_case_only_change() {
    let t = sandbox();
    write(&t.path().join("a.txt"), b"a");
    write(&t.path().join("b.txt"), b"b");
    assert!(ops::rename(&t.path().join("a.txt"), "b.txt").is_err());
    assert!(ops::rename(&t.path().join("a.txt"), "A.txt").is_ok());
    assert!(names(t.path()).contains(&"A.txt".to_string()));
}

/* ----------------------------------------------------------- transfer */

#[test]
fn copy_into_same_folder_makes_numbered_duplicate() {
    let t = sandbox();
    write(&t.path().join("photo.jpg"), b"data");
    let r = ops::transfer(ops::Mode::Copy, &[t.path().join("photo.jpg")], t.path(), |_| {}, &no_cancel());
    assert!(r.ok);
    assert_eq!(names(t.path()), ["photo (2).jpg", "photo.jpg"]);
}

#[test]
fn moving_into_own_folder_changes_nothing() {
    let t = sandbox();
    write(&t.path().join("keep.txt"), b"x");
    let r = ops::transfer(ops::Mode::Move, &[t.path().join("keep.txt")], t.path(), |_| {}, &no_cancel());
    assert!(r.ok);
    assert!(r.results[0].unchanged);
    assert_eq!(names(t.path()), ["keep.txt"]);
}

#[test]
fn move_relocates_tree_and_reports_progress() {
    let t = sandbox();
    write(&t.path().join("src/deep/file.txt"), b"hello");
    fs::create_dir(t.path().join("dest")).unwrap();
    let mut finished = false;
    let r = ops::transfer(ops::Mode::Move, &[t.path().join("src")], &t.path().join("dest"), |p| finished |= p.finished, &no_cancel());
    assert!(r.ok);
    assert_eq!(fs::read_to_string(t.path().join("dest/src/deep/file.txt")).unwrap(), "hello");
    assert!(!t.path().join("src").exists());
    assert!(finished);
}

#[test]
fn folder_cannot_be_copied_into_itself() {
    let t = sandbox();
    write(&t.path().join("parent/child/f.txt"), b"x");
    let r = ops::transfer(ops::Mode::Copy, &[t.path().join("parent")], &t.path().join("parent/child"), |_| {}, &no_cancel());
    assert!(!r.ok);
    assert!(r.results[0].error.as_deref().unwrap().contains("into itself"));
}

#[test]
fn similarly_named_sibling_is_not_mistaken_for_a_child() {
    // "/x/a" is not inside "/x/ab": the check must compare path components.
    let t = sandbox();
    write(&t.path().join("a/f.txt"), b"x");
    fs::create_dir(t.path().join("ab")).unwrap();
    let r = ops::transfer(ops::Mode::Copy, &[t.path().join("a")], &t.path().join("ab"), |_| {}, &no_cancel());
    assert!(r.ok, "{:?}", r.results);
}

#[test]
fn special_files_are_skipped_instead_of_hanging() {
    let t = sandbox();
    let pipe = t.path().join("pipe");
    assert!(Command::new("mkfifo").arg(&pipe).status().unwrap().success());
    fs::create_dir(t.path().join("dest")).unwrap();
    let r = ops::transfer(ops::Mode::Copy, &[pipe], &t.path().join("dest"), |_| {}, &no_cancel());
    assert!(!r.ok);
    assert!(r.results[0].error.as_deref().unwrap().contains("special file"));
    assert!(names(&t.path().join("dest")).is_empty());
}

#[test]
fn cancelling_a_copy_leaves_no_partial_destination() {
    let t = sandbox();
    write(&t.path().join("big.bin"), &vec![0u8; 4 << 20]);
    fs::create_dir(t.path().join("dest")).unwrap();
    let cancel = AtomicBool::new(true);
    let r = ops::transfer(ops::Mode::Copy, &[t.path().join("big.bin")], &t.path().join("dest"), |_| {}, &cancel);
    assert!(r.cancelled);
    assert!(names(&t.path().join("dest")).is_empty());
}

/* ------------------------------------------------------ zip / extract */

fn zip_listing(zip: &Path) -> Vec<String> {
    let out = Command::new("unzip").arg("-Z1").arg(zip).output().unwrap();
    let mut v: Vec<String> = String::from_utf8_lossy(&out.stdout).lines().map(str::to_string).collect();
    v.sort();
    v
}

#[test]
fn compress_names_folder_archive_after_whole_name() {
    let t = sandbox();
    write(&t.path().join("v2.1 release/a.txt"), b"x");
    let zip = ops::compress(&[t.path().join("v2.1 release")], t.path()).unwrap();
    assert_eq!(zip.file_name().unwrap(), "v2.1 release.zip");
}

#[test]
fn compress_handles_selection_across_folders() {
    let t = sandbox();
    write(&t.path().join("one/a.txt"), b"A");
    write(&t.path().join("two/b.txt"), b"B");
    let zip = ops::compress(&[t.path().join("one/a.txt"), t.path().join("two/b.txt")], t.path()).unwrap();
    assert_eq!(zip_listing(&zip), ["a.txt", "b.txt"]);
}

#[test]
fn extract_round_trips_without_double_nesting() {
    let t = sandbox();
    write(&t.path().join("Project/docs/readme.md"), b"# hi");
    let zip = ops::compress(&[t.path().join("Project")], t.path()).unwrap();
    fs::remove_dir_all(t.path().join("Project")).unwrap();

    let out = ops::extract(&zip, None).unwrap();
    assert_eq!(out.file_name().unwrap(), "Project");
    assert_eq!(fs::read_to_string(out.join("docs/readme.md")).unwrap(), "# hi");
    let again = ops::extract(&zip, None).unwrap();
    assert_eq!(again.file_name().unwrap(), "Project (2)");
}

#[test]
fn extract_refuses_non_zip_and_cleans_up_bad_one() {
    let t = sandbox();
    write(&t.path().join("notes.txt"), b"x");
    assert!(ops::extract(&t.path().join("notes.txt"), None).is_err());
    write(&t.path().join("broken.zip"), b"not really a zip");
    assert!(ops::extract(&t.path().join("broken.zip"), None).is_err());
    assert!(!t.path().join("broken").exists());
}

/* ------------------------------------------------------------ listing */

#[test]
fn listing_hides_dotfiles_and_sorts_naturally() {
    let t = sandbox();
    for n in ["file 10.txt", "file 2.txt", "File 1.txt", ".secret"] {
        write(&t.path().join(n), b"x");
    }
    let l = list::read_directory(t.path(), false);
    let got: Vec<_> = l.entries.iter().map(|e| e.name.as_str()).collect();
    assert_eq!(got, ["File 1.txt", "file 2.txt", "file 10.txt"]);
    assert_eq!(list::read_directory(t.path(), true).entries.len(), 4);
    assert_eq!(l.entries[0].ext, "txt");
}

#[test]
fn listing_a_missing_folder_reports_enoent() {
    let l = list::read_directory(Path::new("/definitely/not/here"), false);
    assert_eq!(l.code.as_deref(), Some("ENOENT"));
    assert!(l.error.unwrap().contains("isn't accessible"));
}

#[test]
fn broken_symlink_is_listed_as_broken() {
    let t = sandbox();
    std::os::unix::fs::symlink(t.path().join("gone"), t.path().join("link")).unwrap();
    let e = list::entry_for(&t.path().join("link")).unwrap();
    assert!(e.is_link && e.broken);
}

#[test]
fn folder_size_totals_a_tree() {
    let t = sandbox();
    write(&t.path().join("a/1.bin"), &[0u8; 100]);
    write(&t.path().join("a/b/2.bin"), &[0u8; 50]);
    let s = list::folder_size(t.path(), std::time::Duration::from_secs(5), &no_cancel());
    assert_eq!((s.bytes, s.files, s.folders), (150, 2, 2));
}

/* -------------------------------------------------------------- C ABI */

fn call(p: *mut std::ffi::c_char) -> serde_json::Value {
    let text = unsafe { CStr::from_ptr(p) }.to_str().unwrap().to_owned();
    unsafe { ffi::fe_string_free(p) };
    serde_json::from_str(&text).unwrap()
}
fn c(s: &str) -> CString {
    CString::new(s).unwrap()
}

#[test]
fn c_abi_lists_and_creates_with_renderer_shaped_json() {
    let t = sandbox();
    let dir = c(t.path().to_str().unwrap());
    let made = call(unsafe { ffi::fe_create_folder(dir.as_ptr(), c("New folder").as_ptr()) });
    assert_eq!(made["ok"], true);
    let listing = call(unsafe { ffi::fe_list_dir(dir.as_ptr(), false) });
    assert_eq!(listing["ok"], true);
    assert_eq!(listing["entries"][0]["name"], "New folder");
    assert_eq!(listing["entries"][0]["isDir"], true);
}

#[test]
fn c_abi_reports_bad_input_instead_of_crashing() {
    let r = call(unsafe { ffi::fe_list_dir(std::ptr::null(), false) });
    assert_eq!(r["ok"], false);
    let r = call(unsafe { ffi::fe_delete_permanently(c("not json").as_ptr()) });
    assert_eq!(r["ok"], false);
    let r = call(unsafe { ffi::fe_create_folder(c("/tmp").as_ptr(), c("bad/name").as_ptr()) });
    assert_eq!(r["ok"], false);
}

#[test]
fn c_abi_cancel_token_stops_a_transfer() {
    let t = sandbox();
    write(&t.path().join("big.bin"), &vec![0u8; 4 << 20]);
    fs::create_dir(t.path().join("dest")).unwrap();
    let token = ffi::fe_cancel_token_new();
    ffi::fe_cancel(token);
    let paths = c(&serde_json::to_string(&[t.path().join("big.bin")]).unwrap());
    let dest = c(t.path().join("dest").to_str().unwrap());
    let r = call(unsafe { ffi::fe_transfer(0, paths.as_ptr(), dest.as_ptr(), None, std::ptr::null_mut(), token) });
    ffi::fe_cancel_token_free(token);
    assert_eq!(r["cancelled"], true);
    assert!(names(&PathBuf::from(t.path().join("dest"))).is_empty());
}
