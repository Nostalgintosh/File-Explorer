//! File Explorer: Windows 11's File Explorer, rebuilt natively for macOS.
//!
//! Rust throughout: `fe_core` does the file work, `fe_platform` talks to
//! macOS, and this crate draws the window with Slint.

mod assets;
mod format;
mod menus;
mod places;
mod settings;
mod window;

slint::include_modules!();

use slint::ComponentHandle;
use std::path::PathBuf;

fn set_glyphs(ui: &AppWindow) {
    use assets::glyph as g;
    let gl = ui.global::<Glyphs>();
    gl.set_back(g("back"));
    gl.set_forward(g("forward"));
    gl.set_up(g("up"));
    gl.set_refresh(g("refresh"));
    gl.set_add(g("add"));
    gl.set_close(g("close"));
    gl.set_search(g("search"));
    gl.set_new_item(g("newItem"));
    gl.set_cut(g("cut"));
    gl.set_copy(g("copy"));
    gl.set_paste(g("paste"));
    gl.set_rename(g("rename"));
    gl.set_share(g("share"));
    gl.set_delete(g("delete"));
    gl.set_sort(g("sort"));
    gl.set_view(g("view"));
    gl.set_ellipsis(g("ellipsis"));
    gl.set_chevron_down(g("chevronDown"));
    gl.set_chevron_up(g("chevronUp"));
    gl.set_preview_pane(g("previewPane"));
    let mg = ui.global::<MenuGlyphs>();
    mg.set_check(g("check"));
    mg.set_chevron_right(g("chevronRight"));
    let hg = ui.global::<HomeGlyphs>();
    hg.set_clock(g("clock"));
    hg.set_star(g("star"));
    hg.set_people(g("people"));
    hg.set_rename(g("rename"));
}

fn main() -> Result<(), slint::PlatformError> {
    // Tabs live in the title bar: a transparent, full-size title bar keeps
    // the traffic lights and lets the content run underneath them.
    #[cfg(target_os = "macos")]
    let selector = slint::BackendSelector::new().with_winit_window_attributes_hook(|attrs| {
        use slint::winit_030::winit::platform::macos::WindowAttributesExtMacOS;
        attrs.with_titlebar_transparent(true).with_fullsize_content_view(true).with_title_hidden(true)
    });
    #[cfg(not(target_os = "macos"))]
    let selector = slint::BackendSelector::new();
    selector.select()?;

    let start = std::env::args_os()
        .skip(1)
        .map(PathBuf::from)
        .find(|p| p.is_dir())
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| places::HOME.to_string());

    let ui = AppWindow::new()?;
    #[cfg(not(target_os = "macos"))]
    ui.set_traffic_lights(8.0);
    set_glyphs(&ui);
    let app = window::App::new(&ui, &start);

    // Other apps' "Show in Finder" and opened folders, once File Explorer is
    // the file viewer, plus the folder that launched it.
    #[cfg(target_os = "macos")]
    fe_platform::install_event_handlers(|request| {
        let _ = slint::invoke_from_event_loop(move || {
            let Some(app) = window::current() else { return };
            match request {
                fe_platform::ViewerRequest::Open(paths) => app.open_external(&paths),
                fe_platform::ViewerRequest::Reveal(paths) => {
                    app.reveal(&paths);
                    app.bring_to_front();
                }
            }
        });
    });

    #[cfg(target_os = "macos")]
    slint::Timer::single_shot(std::time::Duration::ZERO, fe_platform::reinstall_event_handlers);

    let result = ui.run();
    drop(app);
    result
}
