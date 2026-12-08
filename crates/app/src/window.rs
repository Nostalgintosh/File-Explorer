//! The window's behaviour: tabs and history, listing, selection, the command
//! bar and menus, file operations, Home, the preview pane and dialogs.

use crate::menus::{self, cmd, sep, Action, Spec};
use crate::places::{self, Place, HOME};
use crate::settings::{self, Settings};
use crate::{assets, format, AppWindow, Detail, DialogInfo, FileRow, HomeCard, HomeRow, PreviewInfo, TabItem};
use fe_core::list::{self, Entry};
use fe_core::{ops, store};
use slint::{ComponentHandle, Image, Model, ModelRc, SharedString, Timer, TimerMode, VecModel};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

const IS_MAC: bool = cfg!(target_os = "macos");

fn m(key: &str) -> String {
    if IS_MAC { format!("⌘{key}") } else { format!("Ctrl+{key}") }
}
fn ms(key: &str) -> String {
    if IS_MAC { format!("⇧⌘{key}") } else { format!("Ctrl+Shift+{key}") }
}

const SORT_KEYS: [(&str, &str); 4] = [("name", "Name"), ("dateModified", "Date modified"), ("type", "Type"), ("size", "Size")];

pub struct Tab {
    pub path: String,
    history: Vec<String>,
    index: usize,
    selection: HashSet<String>,
    home_which: i32,
}

impl Tab {
    fn new(path: &str) -> Self {
        Tab { path: path.into(), history: vec![path.into()], index: 0, selection: HashSet::new(), home_which: 0 }
    }
}

enum Pending {
    Prompt(Box<dyn FnOnce(&Rc<App>, String)>),
    Confirm(Box<dyn FnOnce(&Rc<App>)>),
    Info,
    Progress(Arc<AtomicBool>),
}

struct OpenMenu {
    actions: HashMap<String, Action>,
    subs: HashMap<usize, Vec<Spec>>,
    tops: Vec<f32>,
    x: f32,
    y: f32,
    open: Option<usize>,
}

#[derive(Default)]
struct State {
    tabs: Vec<Tab>,
    active: usize,
    entries: Vec<Entry>,
    view: Vec<Entry>,
    selected: Vec<bool>,
    anchor: Option<usize>,
    home_items: Vec<Entry>,
    home_activity: Vec<(String, f64)>,
    home_selected: Vec<bool>,
    home_cards: Vec<Entry>,
    clipboard: Vec<PathBuf>,
    clipboard_cut: bool,
    places: Vec<Place>,
    stamp: Option<SystemTime>,
    load_seq: u64,
    preview_seq: u64,
    typed: String,
    typed_at: Option<Instant>,
}

pub struct App {
    pub ui: slint::Weak<AppWindow>,
    st: RefCell<State>,
    settings: RefCell<Settings>,
    menu: RefCell<Option<OpenMenu>>,
    pending: RefCell<Option<Pending>>,
    rows: Rc<VecModel<FileRow>>,
    home_rows: Rc<VecModel<HomeRow>>,
    home_cards: Rc<VecModel<HomeCard>>,
    tabs_model: Rc<VecModel<TabItem>>,
    preview_timer: Timer,
    watch_timer: Timer,
    notice_timer: Timer,
    /// Waits for a new Finder window to show its folder (see `catch_finder`).
    finder_timer: Timer,
    /// File Explorer is the file browser, so Finder windows are caught.
    catching: std::cell::Cell<bool>,
    finder_error_shown: std::cell::Cell<bool>,
    data: PathBuf,
}

thread_local! {
    static CURRENT: RefCell<Option<std::rc::Weak<App>>> = const { RefCell::new(None) };
}

/// The app on the UI thread, for events that arrive from elsewhere.
pub fn current() -> Option<Rc<App>> {
    CURRENT.with(|c| c.borrow().as_ref().and_then(|w| w.upgrade()))
}

fn name_of(path: &str) -> String {
    Path::new(path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.to_string())
}

fn copy_text(text: &str) {
    use std::io::Write;
    if let Ok(mut child) = std::process::Command::new("/usr/bin/pbcopy").stdin(std::process::Stdio::piped()).spawn() {
        if let Some(stdin) = child.stdin.as_mut() {
            let _ = stdin.write_all(text.as_bytes());
        }
        let _ = child.wait();
    }
}

impl App {
    pub fn new(ui: &AppWindow, start: &str) -> Rc<App> {
        let app = Rc::new(App {
            ui: ui.as_weak(),
            st: RefCell::new(State::default()),
            settings: RefCell::new(Settings::load()),
            menu: RefCell::new(None),
            pending: RefCell::new(None),
            rows: Rc::new(VecModel::default()),
            home_rows: Rc::new(VecModel::default()),
            home_cards: Rc::new(VecModel::default()),
            tabs_model: Rc::new(VecModel::default()),
            preview_timer: Timer::default(),
            watch_timer: Timer::default(),
            notice_timer: Timer::default(),
            finder_timer: Timer::default(),
            catching: std::cell::Cell::new(false),
            finder_error_shown: std::cell::Cell::new(false),
            data: settings::data_dir(),
        });
        CURRENT.with(|c| *c.borrow_mut() = Some(Rc::downgrade(&app)));
        ui.set_rows(ModelRc::from(app.rows.clone()));
        ui.set_home_rows(ModelRc::from(app.home_rows.clone()));
        ui.set_home_cards(ModelRc::from(app.home_cards.clone()));
        ui.set_tabs(ModelRc::from(app.tabs_model.clone()));
        app.reload_places();
        {
            let s = app.settings.borrow().clone();
            app.apply_theme(&s.theme, false);
            ui.set_preview_visible(s.preview_pane);
            app.sync_sort_header();
        }
        app.wire(ui);
        app.new_tab(start, true);

        app.catching.set(app.is_default_viewer());
        app.watch_finder();

        // Folders change on disk: refresh, keeping the selection. Also follow
        // Finder if it relaunches, and the Accessibility switch.
        let weak = Rc::downgrade(&app);
        app.watch_timer.start(TimerMode::Repeated, Duration::from_millis(1500), move || {
            if let Some(app) = weak.upgrade() {
                app.check_for_changes();
                app.watch_finder();
            }
        });
        app
    }

    fn ui(&self) -> AppWindow {
        self.ui.upgrade().expect("window")
    }

    /* ======================================================= wiring */

    fn wire(self: &Rc<Self>, ui: &AppWindow) {
        macro_rules! on {
            ($setter:ident, |$app:ident $(, $arg:ident)*| $body:expr) => {{
                let weak = Rc::downgrade(self);
                ui.$setter(move |$($arg),*| {
                    if let Some($app) = weak.upgrade() {
                        $body
                    }
                });
            }};
        }
        on!(on_new_tab, |app| app.new_tab(HOME, true));
        on!(on_select_tab, |app, i| app.activate(i as usize));
        on!(on_close_tab, |app, i| app.close_tab(i as usize));
        on!(on_back, |app| app.back());
        on!(on_forward, |app| app.forward());
        on!(on_up, |app| app.up());
        on!(on_refresh, |app| app.refresh());
        on!(on_navigate_typed, |app, text| app.navigate_typed(&text));
        on!(on_search_edited, |app, _t| app.apply_filter(None));
        on!(on_place_clicked, |app, i| app.place_clicked(i as usize));
        on!(on_command, |app, name| app.command(&name));
        on!(on_drop_menu, |app, which, x, y| app.drop_menu(&which, x, y));
        on!(on_row_pressed, |app, i, c, s| app.press(i as usize, c, s));
        on!(on_row_open, |app, i| app.open_row(i as usize));
        on!(on_row_menu, |app, _i, x, y| app.item_menu(x, y));
        on!(on_background_menu, |app, x, y| app.background_menu(x, y));
        on!(on_background_pressed, |app| app.select_none());
        on!(on_sort_by, |app, col| app.sort_by_column(col as usize));
        on!(on_menu_activate, |app, id| app.menu_activate(&id));
        on!(on_menu_hover, |app, i| app.menu_hover(i as usize));
        on!(on_menu_dismiss, |app| app.close_menu());
        on!(on_dialog_done, |app, ok| app.dialog_done(ok));
        on!(on_home_show, |app, w| app.home_show(w));
        on!(on_home_card_pressed, |app, i, c, s| app.home_card_pressed(i as usize, c, s));
        on!(on_home_card_open, |app, i| app.home_card_open(i as usize));
        on!(on_home_row_pressed, |app, i, c, s| app.press(i as usize, c, s));
        on!(on_home_row_open, |app, i| app.open_row(i as usize));
        on!(on_drag_window, |app| app.drag_window());
        on!(on_zoom_window, |app| app.zoom_window());
        {
            let weak = Rc::downgrade(self);
            ui.on_key(move |text, cmd, shift, alt| weak.upgrade().is_some_and(|app| app.key(&text, cmd, shift, alt)));
        }
    }

    /* ======================================================= window */

    fn drag_window(&self) {
        use slint::winit_030::WinitWindowAccessor;
        self.ui().window().with_winit_window(|w| {
            let _ = w.drag_window();
        });
    }

    fn zoom_window(&self) {
        use slint::winit_030::WinitWindowAccessor;
        self.ui().window().with_winit_window(|w| w.set_maximized(!w.is_maximized()));
    }

    pub fn bring_to_front(&self) {
        use slint::winit_030::WinitWindowAccessor;
        let ui = self.ui();
        let _ = ui.show();
        ui.window().with_winit_window(|w| {
            w.set_minimized(false);
            w.focus_window();
        });
    }

    /* ======================================================= tabs and history */

    fn on_home(&self) -> bool {
        let st = self.st.borrow();
        st.tabs.get(st.active).is_some_and(|t| t.path == HOME)
    }

    fn path(&self) -> String {
        let st = self.st.borrow();
        st.tabs.get(st.active).map(|t| t.path.clone()).unwrap_or_else(|| HOME.into())
    }

    pub fn new_tab(self: &Rc<Self>, path: &str, activate: bool) {
        let index = {
            let mut st = self.st.borrow_mut();
            st.tabs.push(Tab::new(path));
            st.tabs.len() - 1
        };
        if activate {
            self.activate(index);
        } else {
            self.render_tabs();
        }
    }

    fn activate(self: &Rc<Self>, index: usize) {
        {
            let mut st = self.st.borrow_mut();
            if index >= st.tabs.len() {
                return;
            }
            // Remember where the outgoing tab was.
            let keep = self.selected_paths_locked(&st);
            let active = st.active;
            if let Some(t) = st.tabs.get_mut(active) {
                t.selection = keep;
            }
            st.active = index;
        }
        let (path, sel) = {
            let st = self.st.borrow();
            (st.tabs[index].path.clone(), st.tabs[index].selection.clone())
        };
        self.ui().set_search(SharedString::new());
        self.load(&path, Some(sel));
    }

    fn close_tab(self: &Rc<Self>, index: usize) {
        let (count, active) = {
            let st = self.st.borrow();
            (st.tabs.len(), st.active)
        };
        if count <= 1 {
            // Closing the last tab closes the window, as in Explorer.
            let _ = self.ui().hide();
            let _ = slint::quit_event_loop();
            return;
        }
        let next = {
            let mut st = self.st.borrow_mut();
            st.tabs.remove(index);
            if index < active || active >= st.tabs.len() {
                st.active = active.saturating_sub(1);
            } else if index == active {
                st.active = index.min(st.tabs.len() - 1);
            }
            st.active
        };
        if index == active {
            // The listing belongs to the tab that went away.
            let (path, sel) = {
                let st = self.st.borrow();
                (st.tabs[next].path.clone(), st.tabs[next].selection.clone())
            };
            self.load(&path, Some(sel));
        } else {
            self.render_tabs();
        }
    }

    fn cycle_tab(self: &Rc<Self>, step: i32) {
        let (n, a) = {
            let st = self.st.borrow();
            (st.tabs.len() as i32, st.active as i32)
        };
        self.activate(((a + step).rem_euclid(n)) as usize);
    }

    fn render_tabs(&self) {
        let st = self.st.borrow();
        let items: Vec<TabItem> = st
            .tabs
            .iter()
            .enumerate()
            .map(|(i, t)| TabItem { title: self.title_for(&st, &t.path).into(), icon: self.icon_for_path(&st, &t.path), active: i == st.active })
            .collect();
        self.tabs_model.set_vec(items);
    }

    fn title_for(&self, st: &State, path: &str) -> String {
        if path == HOME {
            return "Home".into();
        }
        if let Some(p) = st.places.iter().find(|p| !p.separator && p.path == path) {
            return p.name.clone();
        }
        if path == "/" { "Macintosh HD".into() } else { name_of(path) }
    }

    fn icon_for_path(&self, st: &State, path: &str) -> Image {
        if let Some(p) = st.places.iter().find(|p| !p.separator && p.path == path) {
            return p.icon.clone();
        }
        assets::icon("folders/folder")
    }

    pub fn navigate(self: &Rc<Self>, path: &str) {
        self.navigate_select(path, HashSet::new());
    }

    /// Go to `path` in this tab's history and select `select` there.
    fn navigate_select(self: &Rc<Self>, path: &str, select: HashSet<String>) {
        let same = self.path() == path;
        if !same {
            let mut st = self.st.borrow_mut();
            let active = st.active;
            let tab = &mut st.tabs[active];
            tab.history.truncate(tab.index + 1);
            tab.history.push(path.into());
            tab.index = tab.history.len() - 1;
            tab.path = path.into();
        }
        self.ui().set_search(SharedString::new());
        if same && select.is_empty() {
            self.refresh();
        } else {
            self.load(path, Some(select));
            self.ui().invoke_scroll_to(0);
        }
    }

    fn go_history(self: &Rc<Self>, step: i32) {
        let path = {
            let mut st = self.st.borrow_mut();
            let active = st.active;
            let tab = &mut st.tabs[active];
            let next = tab.index as i32 + step;
            if next < 0 || next as usize >= tab.history.len() {
                return;
            }
            tab.index = next as usize;
            tab.path = tab.history[tab.index].clone();
            tab.path.clone()
        };
        self.load(&path, Some(HashSet::new()));
    }

    fn back(self: &Rc<Self>) {
        self.go_history(-1);
    }

    fn forward(self: &Rc<Self>) {
        self.go_history(1);
    }

    fn up(self: &Rc<Self>) {
        let path = self.path();
        if path == HOME {
            return;
        }
        if let Some(parent) = Path::new(&path).parent() {
            // Land on the folder we came from.
            let mut sel = HashSet::new();
            sel.insert(path.clone());
            self.navigate_select(&parent.to_string_lossy(), sel);
        }
    }

    fn refresh(self: &Rc<Self>) {
        let path = self.path();
        let keep = self.selected_paths();
        self.reload_places();
        self.load(&path, Some(keep));
    }

    fn navigate_typed(self: &Rc<Self>, input: &str) {
        let text = input.trim();
        if text.is_empty() || text.eq_ignore_ascii_case("home") {
            self.navigate(HOME);
            return;
        }
        let mut path = if let Some(rest) = text.strip_prefix('~') {
            places::home_dir().join(rest.trim_start_matches('/'))
        } else {
            PathBuf::from(text)
        };
        if path.is_relative() {
            let base = if self.on_home() { places::home_dir() } else { PathBuf::from(self.path()) };
            path = base.join(path);
        }
        if path.is_dir() {
            self.navigate(&path.to_string_lossy());
        } else if path.exists() {
            self.reveal(&[path]);
        } else {
            self.notice(&format!("File Explorer can’t find “{text}”. Check the spelling and try again."), true);
            self.ui().set_address(self.address_for(&self.path()).into());
        }
    }

    fn address_for(&self, path: &str) -> String {
        if path == HOME { "Home".into() } else { path.into() }
    }

    fn place_clicked(self: &Rc<Self>, index: usize) {
        let path = self.st.borrow().places.get(index).filter(|p| !p.separator).map(|p| p.path.clone());
        if let Some(path) = path {
            self.navigate(&path);
        }
    }

    fn reload_places(&self) {
        let list = places::places();
        let ui = self.ui();
        let model: Vec<crate::Place> = list.iter().map(|p| crate::Place { name: p.name.clone().into(), icon: p.icon.clone(), separator: p.separator }).collect();
        ui.set_places(ModelRc::new(VecModel::from(model)));
        self.st.borrow_mut().places = list;
    }

    /* ======================================================= listing */

    fn load(self: &Rc<Self>, path: &str, select: Option<HashSet<String>>) {
        let ui = self.ui();
        self.close_menu();
        let keep = select.unwrap_or_else(|| {
            let st = self.st.borrow();
            st.tabs[st.active].selection.clone()
        });
        {
            let mut st = self.st.borrow_mut();
            let active = st.active;
            st.tabs[active].selection = keep.clone();
        }
        self.render_tabs();
        let place_index = {
            let st = self.st.borrow();
            st.places.iter().position(|p| !p.separator && p.path == path).map(|i| i as i32).unwrap_or(-1)
        };
        ui.set_place_index(place_index);
        ui.set_address(self.address_for(path).into());
        {
            let st = self.st.borrow();
            let tab = &st.tabs[st.active];
            ui.set_can_back(tab.index > 0);
            ui.set_can_forward(tab.index + 1 < tab.history.len());
            let title = self.title_for(&st, path);
            ui.set_window_title(format!("{title} — File Explorer").into());
        }
        ui.set_can_up(path != HOME && path != "/");
        ui.set_on_home(path == HOME);

        if path == HOME {
            let which = {
                let st = self.st.borrow();
                st.tabs[st.active].home_which
            };
            ui.set_home_which(which);
            self.load_home(Some(keep));
            return;
        }

        let seq = {
            let mut st = self.st.borrow_mut();
            st.load_seq += 1;
            st.stamp = std::fs::metadata(path).and_then(|m| m.modified()).ok();
            st.load_seq
        };
        let show_hidden = self.settings.borrow().show_hidden;
        let dir = path.to_string();
        std::thread::spawn(move || {
            let listing = list::read_directory(Path::new(&dir), show_hidden);
            let _ = slint::invoke_from_event_loop(move || {
                let Some(app) = current() else { return };
                if app.st.borrow().load_seq != seq || app.path() != dir {
                    return; // the user moved on
                }
                let error = listing.error.clone();
                app.st.borrow_mut().entries = listing.entries;
                app.ui().set_empty_text(error.unwrap_or_else(|| "This folder is empty.".into()).into());
                app.apply_filter(Some(keep));
                if let Some(i) = app.first_selected() {
                    app.ui().invoke_scroll_to(i as i32);
                }
            });
        });
    }

    fn check_for_changes(self: &Rc<Self>) {
        if self.on_home() || self.ui.upgrade().is_none() {
            return;
        }
        let path = self.path();
        let now = std::fs::metadata(&path).and_then(|m| m.modified()).ok();
        let changed = {
            let st = self.st.borrow();
            now.is_some() && now != st.stamp
        };
        if changed {
            let keep = self.selected_paths();
            self.load(&path, Some(keep));
        }
    }

    fn sort_view(&self, view: &mut [Entry]) {
        let s = self.settings.borrow();
        let asc = s.sort_ascending;
        let key = s.sort_key.clone();
        drop(s);
        view.sort_by(|a, b| {
            // Folders first, as in Explorer, whichever way the column runs.
            let folders = b.is_dir.cmp(&a.is_dir);
            if folders != std::cmp::Ordering::Equal {
                return folders;
            }
            let o = match key.as_str() {
                "dateModified" => a.mtime.partial_cmp(&b.mtime).unwrap_or(std::cmp::Ordering::Equal),
                "type" => format::kind(a).to_lowercase().cmp(&format::kind(b).to_lowercase()),
                "size" => a.size.cmp(&b.size),
                _ => std::cmp::Ordering::Equal,
            };
            let o = o.then_with(|| list::natural_cmp(&a.name, &b.name));
            if asc { o } else { o.reverse() }
        });
    }

    /// Filter by the search box (as-you-type, current folder) and repaint.
    fn apply_filter(self: &Rc<Self>, keep: Option<HashSet<String>>) {
        if self.on_home() {
            self.render_home(None);
            return;
        }
        let keep = keep.unwrap_or_else(|| self.selected_paths());
        let query = self.ui().get_search().to_lowercase();
        let mut view: Vec<Entry> = {
            let st = self.st.borrow();
            st.entries.iter().filter(|e| query.is_empty() || e.name.to_lowercase().contains(query.trim())).cloned().collect()
        };
        self.sort_view(&mut view);
        let selected: Vec<bool> = view.iter().map(|e| keep.contains(&e.path)).collect();
        let rows: Vec<FileRow> = view
            .iter()
            .zip(&selected)
            .map(|(e, &sel)| FileRow {
                name: e.name.clone().into(),
                icon: assets::for_entry(e),
                modified: format::date(e.mtime).into(),
                kind: format::kind(e).into(),
                size: if e.is_dir { SharedString::new() } else { format::size(e.size).into() },
                selected: sel,
                dim: e.hidden || self.is_cut(&e.path),
            })
            .collect();
        let empty = view.is_empty();
        {
            let mut st = self.st.borrow_mut();
            st.anchor = selected.iter().position(|&s| s);
            st.view = view;
            st.selected = selected;
            if !empty {
                // nothing
            }
        }
        self.rows.set_vec(rows);
        if empty && !query.is_empty() {
            self.ui().set_empty_text("No items match your search.".into());
        }
        self.selection_changed();
    }

    fn is_cut(&self, path: &str) -> bool {
        let st = self.st.borrow();
        st.clipboard_cut && st.clipboard.iter().any(|p| p.as_os_str() == path)
    }

    /* ======================================================= selection */

    fn selected_paths_locked(&self, st: &State) -> HashSet<String> {
        if st.tabs.get(st.active).is_some_and(|t| t.path == HOME) {
            st.home_items.iter().zip(&st.home_selected).filter(|(_, &s)| s).map(|(e, _)| e.path.clone()).collect()
        } else {
            st.view.iter().zip(&st.selected).filter(|(_, &s)| s).map(|(e, _)| e.path.clone()).collect()
        }
    }

    fn selected_paths(&self) -> HashSet<String> {
        let st = self.st.borrow();
        self.selected_paths_locked(&st)
    }

    /// The selected entries, in list order.
    pub fn selected(&self) -> Vec<Entry> {
        let st = self.st.borrow();
        if self.on_home_locked(&st) {
            st.home_items.iter().zip(&st.home_selected).filter(|(_, &s)| s).map(|(e, _)| e.clone()).collect()
        } else {
            st.view.iter().zip(&st.selected).filter(|(_, &s)| s).map(|(e, _)| e.clone()).collect()
        }
    }

    fn on_home_locked(&self, st: &State) -> bool {
        st.tabs.get(st.active).is_some_and(|t| t.path == HOME)
    }

    fn first_selected(&self) -> Option<usize> {
        let st = self.st.borrow();
        let sel = if self.on_home_locked(&st) { &st.home_selected } else { &st.selected };
        sel.iter().position(|&s| s)
    }

    fn count(&self) -> usize {
        let st = self.st.borrow();
        if self.on_home_locked(&st) { st.home_items.len() } else { st.view.len() }
    }

    /// Apply a new selection vector to whichever list is showing.
    fn set_selection(self: &Rc<Self>, sel: Vec<bool>) {
        let home = self.on_home();
        {
            let mut st = self.st.borrow_mut();
            if home {
                st.home_selected = sel.clone();
            } else {
                st.selected = sel.clone();
            }
        }
        if home {
            for (i, &s) in sel.iter().enumerate() {
                if let Some(mut r) = self.home_rows.row_data(i) {
                    if r.selected != s {
                        r.selected = s;
                        self.home_rows.set_row_data(i, r);
                    }
                }
            }
            self.sync_cards();
        } else {
            for (i, &s) in sel.iter().enumerate() {
                if let Some(mut r) = self.rows.row_data(i) {
                    if r.selected != s {
                        r.selected = s;
                        self.rows.set_row_data(i, r);
                    }
                }
            }
        }
        self.selection_changed();
    }

    fn press(self: &Rc<Self>, i: usize, cmd: bool, shift: bool) {
        let n = self.count();
        if i >= n {
            return;
        }
        let (mut sel, anchor) = {
            let st = self.st.borrow();
            let sel = if self.on_home_locked(&st) { st.home_selected.clone() } else { st.selected.clone() };
            (sel, st.anchor)
        };
        sel.resize(n, false);
        if shift {
            let a = anchor.unwrap_or(i);
            if !cmd {
                sel.iter_mut().for_each(|s| *s = false);
            }
            for s in &mut sel[a.min(i)..=a.max(i)] {
                *s = true;
            }
        } else if cmd {
            sel[i] = !sel[i];
            self.st.borrow_mut().anchor = Some(i);
        } else {
            sel.iter_mut().for_each(|s| *s = false);
            sel[i] = true;
            self.st.borrow_mut().anchor = Some(i);
        }
        self.set_selection(sel);
    }

    fn select_only(self: &Rc<Self>, i: usize, extend: bool) {
        let n = self.count();
        if n == 0 {
            return;
        }
        let i = i.min(n - 1);
        if extend {
            self.press(i, false, true);
        } else {
            let mut sel = vec![false; n];
            sel[i] = true;
            self.st.borrow_mut().anchor = Some(i);
            self.set_selection(sel);
        }
        self.ui().invoke_scroll_to(i as i32);
    }

    fn select_all(self: &Rc<Self>) {
        let n = self.count();
        self.set_selection(vec![true; n]);
    }

    fn select_none(self: &Rc<Self>) {
        let n = self.count();
        self.set_selection(vec![false; n]);
    }

    fn invert_selection(self: &Rc<Self>) {
        let sel: Vec<bool> = {
            let st = self.st.borrow();
            let s = if self.on_home_locked(&st) { &st.home_selected } else { &st.selected };
            s.iter().map(|s| !s).collect()
        };
        self.set_selection(sel);
    }

    fn selection_changed(self: &Rc<Self>) {
        self.update_status();
        let weak = Rc::downgrade(self);
        self.preview_timer.start(TimerMode::SingleShot, Duration::from_millis(90), move || {
            if let Some(app) = weak.upgrade() {
                app.update_preview();
            }
        });
    }

    fn update_status(&self) {
        let ui = self.ui();
        let items = self.selected();
        let mut text = format::items(self.count());
        if !items.is_empty() {
            text += &format!("    {} {} selected", items.len(), if items.len() == 1 { "item" } else { "items" });
            if items.iter().all(|e| !e.is_dir) {
                text += &format!("  {}", format::size(items.iter().map(|e| e.size).sum()));
            }
        }
        ui.set_status(text.into());
        ui.set_has_selection(!items.is_empty());
        ui.set_can_paste(!self.st.borrow().clipboard.is_empty());
    }

    pub fn notice(&self, message: &str, error: bool) {
        let ui = self.ui();
        ui.set_notice(message.into());
        ui.set_notice_error(error);
        if !error && !message.is_empty() {
            let weak = self.ui.clone();
            let message = message.to_string();
            self.notice_timer.start(TimerMode::SingleShot, Duration::from_secs(4), move || {
                if let Some(ui) = weak.upgrade() {
                    if ui.get_notice() == message.as_str() {
                        ui.set_notice(SharedString::new());
                    }
                }
            });
        }
    }

    /* ======================================================= opening */

    fn open_row(self: &Rc<Self>, i: usize) {
        let entry = {
            let st = self.st.borrow();
            if self.on_home_locked(&st) { st.home_items.get(i).cloned() } else { st.view.get(i).cloned() }
        };
        if let Some(e) = entry {
            self.open_entries(vec![e]);
        }
    }

    fn open_selection(self: &Rc<Self>) {
        let items = self.selected();
        self.open_entries(items);
    }

    fn open_entries(self: &Rc<Self>, items: Vec<Entry>) {
        let folders: Vec<&Entry> = items.iter().filter(|e| e.is_dir && !format::is_app(e)).collect();
        if folders.len() == 1 && items.len() == 1 {
            self.navigate(&folders[0].path);
            return;
        }
        for (i, f) in folders.iter().enumerate() {
            self.new_tab(&f.path, i == 0);
        }
        for e in items.iter().filter(|e| !e.is_dir || format::is_app(e)) {
            self.open_file(&e.path);
        }
    }

    fn open_file(self: &Rc<Self>, path: &str) {
        #[cfg(target_os = "macos")]
        let result = fe_platform::open(Path::new(path));
        #[cfg(not(target_os = "macos"))]
        let result: Result<(), String> = Err("Opening files needs macOS.".into());
        match result {
            Ok(()) => {
                let _ = store::push_recent(&self.data, path, "opened");
                if self.on_home() {
                    self.load_home(None);
                }
            }
            Err(e) => self.notice(&e, true),
        }
    }

    /// Show items selected in their folder (Open file location, Reveal requests).
    pub fn reveal(self: &Rc<Self>, paths: &[PathBuf]) {
        let Some(first) = paths.first() else { return };
        let dir = first.parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|| "/".into());
        let sel: HashSet<String> = paths.iter().filter(|p| p.parent().map(|d| d.to_string_lossy() == dir).unwrap_or(false)).map(|p| p.to_string_lossy().into_owned()).collect();
        self.navigate_select(&dir, sel);
    }

    /// A folder (or file) another app asked us to open.
    pub fn open_external(self: &Rc<Self>, paths: &[PathBuf]) {
        for p in paths {
            if p.is_dir() && !p.to_string_lossy().to_lowercase().ends_with(".app") {
                let fresh = self.on_home() && self.st.borrow().tabs.len() == 1;
                if fresh {
                    self.navigate(&p.to_string_lossy());
                } else {
                    self.new_tab(&p.to_string_lossy(), true);
                }
            } else {
                self.reveal(std::slice::from_ref(p));
            }
        }
        self.bring_to_front();
    }

    fn needs_folder(&self) -> bool {
        if self.on_home() {
            self.notice("Open a folder first. Home shows files from many places.", false);
            return true;
        }
        false
    }

    /* ======================================================= commands */

    fn command(self: &Rc<Self>, name: &str) {
        match name {
            "cut" => self.copy_selection(true),
            "copy" => self.copy_selection(false),
            "paste" => self.paste(),
            "rename" => self.rename(),
            "share" => self.share(),
            "delete" => self.delete(false),
            "preview-pane" => self.toggle_preview(),
            _ => {}
        }
    }

    fn toggle_preview(self: &Rc<Self>) {
        let show = !self.ui().get_preview_visible();
        self.ui().set_preview_visible(show);
        self.settings.borrow_mut().preview_pane = show;
        self.settings.borrow().save();
        if show {
            self.update_preview();
        }
    }

    fn copy_selection(self: &Rc<Self>, cut: bool) {
        let items = self.selected();
        if items.is_empty() {
            return;
        }
        {
            let mut st = self.st.borrow_mut();
            st.clipboard = items.iter().map(|e| PathBuf::from(&e.path)).collect();
            st.clipboard_cut = cut;
        }
        self.notice(&format!("{} {}.", if cut { "Cut" } else { "Copied" }, format::items(items.len())), false);
        self.apply_filter(None);
    }

    fn paste(self: &Rc<Self>) {
        let (paths, cut) = {
            let st = self.st.borrow();
            (st.clipboard.clone(), st.clipboard_cut)
        };
        if paths.is_empty() || self.needs_folder() {
            return;
        }
        let dest = PathBuf::from(self.path());
        let cancel = Arc::new(AtomicBool::new(false));
        self.show_dialog(
            DialogInfo {
                kind: 4,
                title: format!("{} {}", if cut { "Moving" } else { "Copying" }, format::items(paths.len())).into(),
                progress: -1.0,
                ..Default::default()
            },
            Pending::Progress(cancel.clone()),
        );
        std::thread::spawn(move || {
            let mode = if cut { ops::Mode::Move } else { ops::Mode::Copy };
            let mut last = Instant::now() - Duration::from_secs(1);
            let result = ops::transfer(
                mode,
                &paths,
                &dest,
                |p| {
                    if last.elapsed() < Duration::from_millis(80) && !p.finished {
                        return;
                    }
                    last = Instant::now();
                    let fraction = if p.total > 0 { p.done as f32 / p.total as f32 } else { -1.0 };
                    let text = format!("{} of {} · {}", format::size(p.done), format::size(p.total), p.name);
                    let _ = slint::invoke_from_event_loop(move || {
                        if let Some(app) = current() {
                            let ui = app.ui();
                            let mut d = ui.get_dialog();
                            if d.kind == 4 {
                                d.progress = fraction;
                                d.progress_text = text.into();
                                ui.set_dialog(d);
                            }
                        }
                    });
                },
                &cancel,
            );
            let _ = slint::invoke_from_event_loop(move || {
                let Some(app) = current() else { return };
                app.hide_dialog();
                let failed: Vec<_> = result.results.iter().filter(|r| !r.ok).collect();
                if let Some(f) = failed.first() {
                    app.notice(&format!("Couldn’t {} {}. {}", if cut { "move" } else { "copy" }, format::items(failed.len()), f.error.clone().unwrap_or_default()), true);
                } else if result.cancelled {
                    app.notice("Cancelled.", false);
                }
                if cut {
                    // What moved is gone from the clipboard; what didn't stays.
                    let moved: HashSet<String> = result.results.iter().filter(|r| r.ok).map(|r| r.src.clone()).collect();
                    let mut st = app.st.borrow_mut();
                    st.clipboard.retain(|p| !moved.contains(&*p.to_string_lossy()));
                    st.clipboard_cut = !st.clipboard.is_empty();
                }
                let made: HashSet<String> = result.results.iter().filter_map(|r| r.path.clone()).collect();
                let path = app.path();
                app.load(&path, Some(made));
            });
        });
    }

    fn rename(self: &Rc<Self>) {
        let items = self.selected();
        if items.is_empty() {
            return;
        }
        if items.len() == 1 {
            let e = items[0].clone();
            let stem = if e.is_dir { e.name.chars().count() } else { e.name.rfind('.').filter(|&d| d > 0).map(|d| e.name[..d].chars().count()).unwrap_or(e.name.chars().count()) };
            let current = e.name.clone();
            self.prompt("Rename", "", &current, stem, "Rename", move |app, name| {
                if name == e.name || name.trim().is_empty() {
                    return;
                }
                match ops::rename(Path::new(&e.path), &name) {
                    Ok(p) => app.reload_selecting(p),
                    Err(err) => app.notice(&err, true),
                }
            });
            return;
        }
        // Several at once: Explorer's "Name (1)", "Name (2)"…, each keeping its extension.
        let first = &items[0];
        let base = match first.name.rfind('.') {
            Some(d) if d > 0 && !first.is_dir => first.name[..d].to_string(),
            _ => first.name.clone(),
        };
        let len = base.chars().count();
        let count = items.len();
        self.prompt(&format!("Rename {count} items"), "Each item gets this name followed by a number, and keeps its own extension.", &base, len, "Rename", move |app, base| {
            let mut failures = Vec::new();
            for (i, e) in items.iter().enumerate() {
                let ext = match e.name.rfind('.') {
                    Some(d) if d > 0 && !e.is_dir => &e.name[d..],
                    _ => "",
                };
                if let Err(err) = ops::rename(Path::new(&e.path), &format!("{base} ({}){ext}", i + 1)) {
                    failures.push(format!("{}: {err}", e.name));
                }
            }
            if let Some(f) = failures.first() {
                app.notice(&format!("Couldn’t rename {}. {f}", format::items(failures.len())), true);
            }
            app.refresh();
        });
    }

    fn reload_selecting(self: &Rc<Self>, path: PathBuf) {
        let mut sel = HashSet::new();
        sel.insert(path.to_string_lossy().into_owned());
        let p = self.path();
        if p == HOME {
            self.load_home(Some(sel));
        } else {
            self.load(&p, Some(sel));
        }
    }

    fn delete(self: &Rc<Self>, permanent: bool) {
        let items = self.selected();
        if items.is_empty() {
            return;
        }
        let label = if items.len() == 1 { format!("“{}”", items[0].name) } else { format::items(items.len()) };
        if permanent {
            let msg = format!("Are you sure you want to permanently delete {label}? This can’t be undone.");
            self.confirm("Delete permanently?", &msg, "Delete", true, move |app| {
                let paths: Vec<PathBuf> = items.iter().map(|e| PathBuf::from(&e.path)).collect();
                let results = ops::delete_permanently(&paths);
                if let Some(f) = results.iter().find(|r| !r.ok) {
                    app.notice(f.error.as_deref().unwrap_or("Couldn’t delete."), true);
                }
                app.after_change();
            });
            return;
        }
        let mut errors = Vec::new();
        for e in &items {
            #[cfg(target_os = "macos")]
            if let Err(err) = fe_platform::trash(Path::new(&e.path)) {
                errors.push(err);
            }
        }
        match errors.first() {
            Some(e) => self.notice(e, true),
            None => self.notice(&format!("Moved {label} to the Recycle Bin."), false),
        }
        self.reload_places();
        self.after_change();
    }

    fn after_change(self: &Rc<Self>) {
        let p = self.path();
        if p == HOME {
            self.load_home(None);
        } else {
            self.load(&p, Some(HashSet::new()));
        }
    }

    fn share(self: &Rc<Self>) {
        let items = self.selected();
        if items.is_empty() {
            return;
        }
        copy_text(&items.iter().map(|e| e.path.as_str()).collect::<Vec<_>>().join("\n"));
        self.notice(&if items.len() == 1 { format!("Copied the path to “{}” to share.", items[0].name) } else { format!("Copied {} paths to share.", items.len()) }, false);
    }

    fn copy_path(self: &Rc<Self>) {
        let items = self.selected();
        if items.is_empty() {
            return;
        }
        copy_text(&items.iter().map(|e| e.path.as_str()).collect::<Vec<_>>().join("\n"));
        self.notice(if items.len() == 1 { "Path copied." } else { "Paths copied." }, false);
    }

    fn compress(self: &Rc<Self>) {
        let items = self.selected();
        if items.is_empty() || self.needs_folder() {
            return;
        }
        let paths: Vec<PathBuf> = items.iter().map(|e| PathBuf::from(&e.path)).collect();
        match ops::compress(&paths, Path::new(&self.path())) {
            Ok(p) => {
                self.notice(&format!("Created {}.", name_of(&p.to_string_lossy())), false);
                self.reload_selecting(p);
            }
            Err(e) => self.notice(&e, true),
        }
    }

    fn extract(self: &Rc<Self>) {
        let Some(zip) = self.selected().into_iter().find(|e| !e.is_dir && e.ext == "zip") else { return };
        if self.needs_folder() {
            return;
        }
        match ops::extract(Path::new(&zip.path), None) {
            Ok(p) => {
                self.notice(&format!("Extracted to {}.", name_of(&p.to_string_lossy())), false);
                self.reload_selecting(p);
            }
            Err(e) => self.notice(&e, true),
        }
    }

    fn create_shortcuts(self: &Rc<Self>) {
        let dir = PathBuf::from(self.path());
        let mut last = None;
        for e in self.selected() {
            match ops::create_shortcut(Path::new(&e.path), &dir) {
                Ok(p) => last = Some(p),
                Err(err) => self.notice(&err, true),
            }
        }
        if let Some(p) = last {
            self.reload_selecting(p);
        }
    }

    fn open_terminal(self: &Rc<Self>) {
        if self.needs_folder() {
            return;
        }
        #[cfg(target_os = "macos")]
        if let Err(e) = fe_platform::open_terminal(Path::new(&self.path())) {
            self.notice(&e, true);
        }
    }

    fn quick_look(self: &Rc<Self>) {
        let paths: Vec<PathBuf> = self.selected().iter().map(|e| PathBuf::from(&e.path)).collect();
        #[cfg(target_os = "macos")]
        if let Err(e) = fe_platform::quick_look(&paths) {
            self.notice(&e, true);
        }
        #[cfg(not(target_os = "macos"))]
        let _ = paths;
    }

    fn show_in_finder(self: &Rc<Self>) {
        let target = self.selected().first().map(|e| PathBuf::from(&e.path)).unwrap_or_else(|| PathBuf::from(self.path()));
        if target.as_os_str() == HOME {
            return;
        }
        #[cfg(target_os = "macos")]
        if let Err(e) = fe_platform::show_in_finder(&target) {
            self.notice(&e, true);
        }
    }

    fn new_folder(self: &Rc<Self>) {
        if self.needs_folder() {
            return;
        }
        match ops::create_folder(Path::new(&self.path()), "New folder") {
            Ok(p) => self.name_new_item(p, "New folder", "Name the new folder."),
            Err(e) => self.notice(&e, true),
        }
    }

    /// New ▸ a file: create it, then name it straight away, as Explorer does.
    fn new_file(self: &Rc<Self>, name: &str, contents: &[u8]) {
        if self.needs_folder() {
            return;
        }
        match ops::create_file(Path::new(&self.path()), name, contents) {
            Ok(p) => self.name_new_item(p, "New item", "Name the new item."),
            Err(e) => self.notice(&e, true),
        }
    }

    fn name_new_item(self: &Rc<Self>, made: PathBuf, title: &str, message: &str) {
        self.reload_selecting(made.clone());
        let current = name_of(&made.to_string_lossy());
        let stem = if made.is_dir() { current.chars().count() } else { current.rfind('.').map(|d| current[..d].chars().count()).unwrap_or(current.chars().count()) };
        let original = current.clone();
        self.prompt(title, message, &current, stem, "OK", move |app, name| {
            if name != original && !name.trim().is_empty() {
                match ops::rename(&made, &name) {
                    Ok(p) => app.reload_selecting(p),
                    Err(e) => app.notice(&e, true),
                }
            }
        });
    }

    fn toggle_favorites(self: &Rc<Self>, items: Vec<Entry>) {
        let remove = items.iter().all(|e| store::is_favorite(&self.data, &e.path));
        for e in &items {
            if store::is_favorite(&self.data, &e.path) == remove {
                if let Err(err) = store::toggle_favorite(&self.data, &e.path) {
                    self.notice(&err, true);
                    return;
                }
            }
        }
        let label = if items.len() == 1 { format!("“{}”", items[0].name) } else { format::items(items.len()) };
        self.notice(&if remove { format!("Removed {label} from Favorites.") } else { format!("Added {label} to Favorites.") }, false);
        if self.on_home() {
            self.load_home(None);
        }
    }

    fn set_hidden(self: &Rc<Self>, show: bool) {
        self.settings.borrow_mut().show_hidden = show;
        self.settings.borrow().save();
        self.notice(if show { "Showing hidden items." } else { "Hiding hidden items." }, false);
        self.refresh();
    }

    fn set_sort(self: &Rc<Self>, key: &str, ascending: bool) {
        {
            let mut s = self.settings.borrow_mut();
            s.sort_key = key.into();
            s.sort_ascending = ascending;
            s.save();
        }
        self.sync_sort_header();
        self.apply_filter(None);
    }

    fn sort_by_column(self: &Rc<Self>, col: usize) {
        let key = SORT_KEYS.get(col).map(|k| k.0).unwrap_or("name");
        let (cur, asc) = {
            let s = self.settings.borrow();
            (s.sort_key.clone(), s.sort_ascending)
        };
        self.set_sort(key, if cur == key { !asc } else { true });
    }

    fn sync_sort_header(&self) {
        let s = self.settings.borrow();
        let ui = self.ui();
        ui.set_sort_column(SORT_KEYS.iter().position(|k| k.0 == s.sort_key).unwrap_or(0) as i32);
        ui.set_sort_ascending(s.sort_ascending);
    }

    fn apply_theme(&self, theme: &str, save: bool) {
        let mode = match theme {
            "light" => 1,
            "dark" => 2,
            _ => 0,
        };
        self.ui().global::<crate::Theme>().set_mode(mode);
        if save {
            self.settings.borrow_mut().theme = theme.into();
            self.settings.borrow().save();
        }
    }

    fn set_default_viewer(self: &Rc<Self>, enable: bool) {
        #[cfg(target_os = "macos")]
        {
            if enable {
                self.confirm(
                    "Make File Explorer your file browser?",
                    "“Show in Finder” in every app, disks you open, and folders that apps such as Maya or Blender open in Finder will come to File Explorer instead. To catch those folders, macOS will ask you to allow File Explorer under Accessibility, and to let it control Finder. Hold Option while opening a folder to keep it in Finder. Finder stays running underneath for the desktop and the Trash. You can switch back here at any time.",
                    "Use File Explorer",
                    false,
                    |app| match fe_platform::set_default_file_viewer(&fe_platform::own_bundle_id(), true) {
                        Ok(()) => {
                            app.catching.set(true);
                            app.finder_error_shown.set(false);
                            if fe_platform::accessibility_allowed(true) {
                                app.watch_finder();
                                app.notice("File Explorer is now your file browser.", false);
                            } else {
                                app.notice("File Explorer is now your file browser. Turn it on under Privacy & Security ▸ Accessibility to catch folders opened in Finder too.", false);
                            }
                        }
                        Err(e) => app.notice(&e, true),
                    },
                );
            } else {
                match fe_platform::set_default_file_viewer(&fe_platform::own_bundle_id(), false) {
                    Ok(()) => {
                        self.catching.set(false);
                        self.watch_finder();
                        self.notice("Finder is your file browser again.", false);
                    }
                    Err(e) => self.notice(&e, true),
                }
            }
        }
        #[cfg(not(target_os = "macos"))]
        let _ = enable;
    }

    /// Start or stop catching Finder windows to match the setting.
    fn watch_finder(self: &Rc<Self>) {
        #[cfg(target_os = "macos")]
        {
            if !self.catching.get() {
                fe_platform::stop_watching_finder();
                return;
            }
            let weak = Rc::downgrade(self);
            fe_platform::watch_finder_windows(move || {
                let Some(app) = weak.upgrade() else { return };
                // Give Finder a moment to show the folder before asking for it.
                let weak = Rc::downgrade(&app);
                app.finder_timer.start(TimerMode::SingleShot, Duration::from_millis(150), move || {
                    if let Some(app) = weak.upgrade() {
                        app.catch_finder();
                    }
                });
            });
        }
    }

    /// Bring the folders Finder just opened over here.
    #[cfg(target_os = "macos")]
    fn catch_finder(self: &Rc<Self>) {
        match fe_platform::take_new_finder_windows() {
            Ok(paths) if !paths.is_empty() => self.open_external(&paths),
            Ok(_) => {}
            Err(e) => {
                if !self.finder_error_shown.replace(true) {
                    self.notice(&e, true);
                }
            }
        }
    }

    /// File Explorer is the file browser but may not watch Finder yet.
    fn needs_accessibility(&self) -> bool {
        #[cfg(target_os = "macos")]
        return self.catching.get() && !fe_platform::accessibility_allowed(false);
        #[cfg(not(target_os = "macos"))]
        false
    }

    fn ask_accessibility(self: &Rc<Self>) {
        #[cfg(target_os = "macos")]
        {
            fe_platform::accessibility_allowed(true);
            let _ = std::process::Command::new("/usr/bin/open")
                .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
                .spawn()
                .map(|mut c| std::thread::spawn(move || c.wait()));
            self.notice("Turn on File Explorer in the list, then come back. It starts catching Finder windows on its own.", false);
        }
    }

    fn is_default_viewer(&self) -> bool {
        #[cfg(target_os = "macos")]
        return fe_platform::is_default_file_viewer(&fe_platform::own_bundle_id());
        #[cfg(not(target_os = "macos"))]
        false
    }

    fn clear_recents(self: &Rc<Self>) {
        match store::clear_recents(&self.data) {
            Ok(()) => self.notice("Cleared the files you opened from Recent.", false),
            Err(e) => self.notice(&e, true),
        }
        self.load_home(None);
    }

    /* ======================================================= menus */

    fn item_specs(self: &Rc<Self>) -> Vec<Spec> {
        let items = self.selected();
        let home = self.on_home();
        let single = (items.len() == 1).then(|| items[0].clone());
        let favorite = !items.is_empty() && items.iter().all(|e| store::is_favorite(&self.data, &e.path));
        let can_paste = !self.st.borrow().clipboard.is_empty() && !home;
        let all_folders = items.iter().all(|e| e.is_dir && !format::is_app(e));
        let fav_items = items.clone();
        menus::tidy(vec![
            Some(Spec::Strip(vec![
                cmd("Cut").glyph("cut").accel(m("X")).on(|a| a.copy_selection(true)),
                cmd("Copy").glyph("copy").accel(m("C")).on(|a| a.copy_selection(false)),
                cmd("Paste").glyph("paste").accel(m("V")).enabled(can_paste).on(|a| a.paste()),
                cmd("Rename").glyph("rename").accel("F2").on(|a| a.rename()),
                cmd("Share").glyph("share").on(|a| a.share()),
                cmd("Delete").glyph("delete").accel(if IS_MAC { "⌘⌫" } else { "Delete" }).danger().on(|a| a.delete(false)),
            ])),
            cmd("Open").glyph("openWith").accel(if IS_MAC { "⌘↓" } else { "Enter" }).on(|a| a.open_selection()).spec(),
            IS_MAC.then(|| cmd("Quick Look").glyph("previewPane").accel("Space").on(|a| a.quick_look())).and_then(Cmd::spec_opt),
            single.clone().filter(|_| home).and_then(|e| cmd("Open file location").glyph("folder").on(move |a| a.reveal(&[PathBuf::from(&e.path)])).spec()),
            all_folders.then(|| cmd("Open in new tab").glyph("newTab").on(|a| {
                let items = a.selected();
                for (i, e) in items.iter().enumerate() {
                    a.new_tab(&e.path, i == 0 && items.len() == 1);
                }
            })).and_then(Cmd::spec_opt),
            sep(),
            cmd(if favorite { "Remove from Favorites" } else { "Add to Favorites" }).glyph(if favorite { "starFilled" } else { "star" }).on(move |a| a.toggle_favorites(fav_items.clone())).spec(),
            sep(),
            single.as_ref().filter(|e| !home && !e.is_dir && e.ext == "zip").and_then(|_| cmd("Extract All…").glyph("compress").on(|a| a.extract()).spec()),
            (!home).then(|| cmd("Compress to ZIP file").glyph("compress").on(|a| a.compress())).and_then(Cmd::spec_opt),
            cmd("Copy as path").glyph("document").accel(ms("C")).on(|a| a.copy_path()).spec(),
            (!home).then(|| cmd("Create shortcut").glyph("shortcut").on(|a| a.create_shortcuts())).and_then(Cmd::spec_opt),
            sep(),
            cmd(if items.len() > 1 { format!("Rename {} items…", items.len()) } else { "Rename".into() }).glyph("rename").accel("F2").on(|a| a.rename()).spec(),
            cmd("Delete").glyph("delete").accel(if IS_MAC { "⌘⌫" } else { "Delete" }).danger().on(|a| a.delete(false)).spec(),
            cmd("Delete permanently…").glyph("delete").accel(if IS_MAC { "⇧⌦" } else { "Shift+Delete" }).danger().on(|a| a.delete(true)).spec(),
            sep(),
            cmd("Show in Finder").glyph("folder").on(|a| a.show_in_finder()).spec(),
            cmd("Properties").glyph("properties").accel(if IS_MAC { "⌘I" } else { "Alt+Enter" }).on(|a| a.properties()).spec(),
        ])
    }

    fn background_specs(self: &Rc<Self>) -> Vec<Spec> {
        let home = self.on_home();
        let can_paste = !self.st.borrow().clipboard.is_empty();
        let recent = home && self.ui().get_home_which() == 0;
        menus::tidy(vec![
            (!home).then(|| cmd("View").glyph("view").sub(self.view_specs())).and_then(Cmd::spec_opt),
            (!home).then(|| cmd("Sort by").glyph("sort").sub(self.sort_specs())).and_then(Cmd::spec_opt),
            cmd("Refresh").glyph("refresh").accel(if IS_MAC { "⌘R" } else { "F5" }).on(|a| a.refresh()).spec(),
            sep(),
            (!home).then(|| cmd("Paste").glyph("paste").accel(m("V")).enabled(can_paste).on(|a| a.paste())).and_then(Cmd::spec_opt),
            (!home).then(|| cmd("Open in Terminal").glyph("terminal").on(|a| a.open_terminal())).and_then(Cmd::spec_opt),
            sep(),
            (!home).then(|| cmd("New").glyph("newItem").sub(self.new_specs())).and_then(Cmd::spec_opt),
            sep(),
            recent.then(|| cmd("Clear recent files").glyph("history").on(|a| a.clear_recents())).and_then(Cmd::spec_opt),
            cmd("Display settings").glyph("display").sub(self.theme_specs()).spec(),
            cmd("Use as default file browser").glyph("home").checked(self.is_default_viewer()).on(|a| {
                let on = a.is_default_viewer();
                a.set_default_viewer(!on);
            }).spec(),
            self.needs_accessibility().then(|| cmd("Catch folders opened in Finder…").glyph("info").on(|a| a.ask_accessibility())).and_then(Cmd::spec_opt),
            (!home).then(|| cmd("Show in Finder").glyph("folder").on(|a| a.show_in_finder())).and_then(Cmd::spec_opt),
            (!home).then(|| cmd("Properties").glyph("properties").on(|a| a.properties())).and_then(Cmd::spec_opt),
            cmd("About File Explorer").glyph("info").on(|a| a.about()).spec(),
        ])
    }

    fn view_specs(self: &Rc<Self>) -> Vec<Spec> {
        let hidden = self.settings.borrow().show_hidden;
        let preview = self.ui().get_preview_visible();
        menus::tidy(vec![
            cmd("Details").glyph("viewDetails").accel(ms("6")).radio(true).on(|_| {}).spec(),
            sep(),
            cmd("Show hidden items").accel(ms(".")).checked(hidden).on(move |a| a.set_hidden(!hidden)).spec(),
            sep(),
            cmd("Preview pane").glyph("previewPane").accel(if IS_MAC { "⌥P" } else { "Alt+P" }).checked(preview).on(|a| a.toggle_preview()).spec(),
        ])
    }

    fn sort_specs(self: &Rc<Self>) -> Vec<Spec> {
        let (key, asc) = {
            let s = self.settings.borrow();
            (s.sort_key.clone(), s.sort_ascending)
        };
        let mut v: Vec<Option<Spec>> = SORT_KEYS
            .iter()
            .map(|(k, label)| {
                let k2 = k.to_string();
                let a2 = if *k == key { asc } else { true };
                cmd(*label).radio(*k == key).on(move |a| a.set_sort(&k2, a2)).spec()
            })
            .collect();
        v.push(sep());
        let k1 = key.clone();
        let k2 = key.clone();
        v.push(cmd("Ascending").radio(asc).on(move |a| a.set_sort(&k1, true)).spec());
        v.push(cmd("Descending").radio(!asc).on(move |a| a.set_sort(&k2, false)).spec());
        menus::tidy(v)
    }

    fn new_specs(self: &Rc<Self>) -> Vec<Spec> {
        /// A 1×1 white 24-bit BMP, so a new "Bitmap image" opens in any editor.
        const BMP: [u8; 58] = [
            0x42, 0x4D, 0x3A, 0, 0, 0, 0, 0, 0, 0, 0x36, 0, 0, 0, 0x28, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 24, 0, 0, 0, 0, 0, 4, 0, 0, 0,
            0x13, 0x0B, 0, 0, 0x13, 0x0B, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xFF, 0xFF, 0xFF, 0,
        ];
        /// An empty ZIP archive: just the end-of-central-directory record.
        const ZIP: [u8; 22] = [0x50, 0x4B, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        menus::tidy(vec![
            cmd("Folder").glyph("folder").accel(ms("N")).on(|a| a.new_folder()).spec(),
            sep(),
            cmd("Text Document").glyph("document").on(|a| a.new_file("New Text Document.txt", b"")).spec(),
            cmd("Markdown Document").glyph("document").on(|a| a.new_file("New Document.md", b"")).spec(),
            cmd("Bitmap image").glyph("personalize").on(|a| a.new_file("New Bitmap Image.bmp", &BMP)).spec(),
            sep(),
            cmd("Compressed (zipped) Folder").glyph("compress").on(|a| a.new_file("New Compressed (zipped) Folder.zip", &ZIP)).spec(),
        ])
    }

    fn theme_specs(self: &Rc<Self>) -> Vec<Spec> {
        let theme = self.settings.borrow().theme.clone();
        menus::tidy(vec![
            cmd("Use system setting").radio(theme == "system").on(|a| a.apply_theme("system", true)).spec(),
            cmd("Light").radio(theme == "light").on(|a| a.apply_theme("light", true)).spec(),
            cmd("Dark").radio(theme == "dark").on(|a| a.apply_theme("dark", true)).spec(),
        ])
    }

    fn more_specs(self: &Rc<Self>) -> Vec<Spec> {
        let home = self.on_home();
        let any = !self.selected().is_empty();
        let preview = self.ui().get_preview_visible();
        let hidden = self.settings.borrow().show_hidden;
        menus::tidy(vec![
            cmd("Select all").glyph("selectAll").accel(m("A")).on(|a| a.select_all()).spec(),
            cmd("Invert selection").on(|a| a.invert_selection()).spec(),
            cmd("Select none").on(|a| a.select_none()).spec(),
            sep(),
            cmd("Copy as path").glyph("document").accel(ms("C")).enabled(any).on(|a| a.copy_path()).spec(),
            (!home).then(|| cmd("Open in Terminal").glyph("terminal").on(|a| a.open_terminal())).and_then(Cmd::spec_opt),
            sep(),
            cmd("Preview pane").glyph("previewPane").accel(if IS_MAC { "⌥P" } else { "Alt+P" }).checked(preview).on(|a| a.toggle_preview()).spec(),
            cmd("Show hidden items").accel(ms(".")).checked(hidden).on(move |a| a.set_hidden(!hidden)).spec(),
            sep(),
            cmd("Use as default file browser").glyph("home").checked(self.is_default_viewer()).on(|a| {
                let on = a.is_default_viewer();
                a.set_default_viewer(!on);
            }).spec(),
            self.needs_accessibility().then(|| cmd("Catch folders opened in Finder…").glyph("info").on(|a| a.ask_accessibility())).and_then(Cmd::spec_opt),
            sep(),
            cmd("Properties").glyph("properties").accel(if IS_MAC { "⌘I" } else { "Alt+Enter" }).on(|a| a.properties()).spec(),
            cmd("About File Explorer").glyph("info").on(|a| a.about()).spec(),
        ])
    }

    fn drop_menu(self: &Rc<Self>, which: &str, x: f32, y: f32) {
        let specs = match which {
            "new" => self.new_specs(),
            "sort" => self.sort_specs(),
            "view" => self.view_specs(),
            _ => self.more_specs(),
        };
        self.open_menu(specs, x, y);
    }

    fn item_menu(self: &Rc<Self>, x: f32, y: f32) {
        let specs = self.item_specs();
        self.open_menu(specs, x, y);
    }

    fn background_menu(self: &Rc<Self>, x: f32, y: f32) {
        // Right-clicking empty space drops the selection first, as Explorer does.
        self.select_none();
        let specs = self.background_specs();
        self.open_menu(specs, x, y);
    }

    fn window_size(&self) -> (f32, f32) {
        let ui = self.ui();
        let s = ui.window().size().to_logical(ui.window().scale_factor());
        (s.width, s.height)
    }

    fn open_menu(self: &Rc<Self>, specs: Vec<Spec>, x: f32, y: f32) {
        let mut actions = HashMap::new();
        let built = menus::build(&specs, "m", &mut actions);
        let (w, h) = self.window_size();
        let x = x.min(w - 290.0).max(4.0);
        let y = if y + built.height > h - 4.0 { (y - built.height).max(4.0).min(h - built.height - 4.0).max(4.0) } else { y };
        let ui = self.ui();
        ui.set_menu_rows(ModelRc::new(VecModel::from(built.rows)));
        ui.set_menu_strip(ModelRc::new(VecModel::from(built.strip)));
        ui.set_menu_checks(built.checks);
        ui.set_menu_icons(built.icons);
        ui.set_menu_x(x);
        ui.set_menu_y(y);
        ui.set_menu_open_index(-1);
        ui.set_sub_open(false);
        ui.set_menu_open(true);
        *self.menu.borrow_mut() = Some(OpenMenu { actions, subs: built.subs, tops: built.tops, x, y, open: None });
    }

    fn menu_hover(self: &Rc<Self>, index: usize) {
        let ui = self.ui();
        let mut guard = self.menu.borrow_mut();
        let Some(menu) = guard.as_mut() else { return };
        if menu.open == Some(index) {
            return;
        }
        match menu.subs.get(&index).cloned() {
            Some(specs) => {
                let built = menus::build(&specs, &format!("s{index}_"), &mut menu.actions);
                let top = menu.tops.get(index).copied().unwrap_or(0.0);
                ui.set_sub_rows(ModelRc::new(VecModel::from(built.rows)));
                ui.set_sub_checks(built.checks);
                ui.set_sub_icons(built.icons);
                ui.set_sub_y(menu.y + top);
                ui.set_sub_open(true);
                ui.set_menu_open_index(index as i32);
                menu.open = Some(index);
            }
            None => {
                ui.set_sub_open(false);
                ui.set_menu_open_index(-1);
                menu.open = None;
            }
        }
        let _ = menu.x;
    }

    fn menu_activate(self: &Rc<Self>, id: &str) {
        let action = self.menu.borrow().as_ref().and_then(|m| m.actions.get(id).cloned());
        self.close_menu();
        if let Some(action) = action {
            action(self);
        }
    }

    fn close_menu(&self) {
        if self.menu.borrow_mut().take().is_some() {
            if let Some(ui) = self.ui.upgrade() {
                ui.set_menu_open(false);
                ui.set_sub_open(false);
            }
        }
    }

    /* ======================================================= dialogs */

    fn show_dialog(&self, info: DialogInfo, pending: Pending) {
        self.close_menu();
        *self.pending.borrow_mut() = Some(pending);
        self.ui().set_dialog(info);
    }

    fn hide_dialog(&self) {
        self.pending.borrow_mut().take();
        let ui = self.ui();
        ui.set_dialog(DialogInfo::default());
        ui.invoke_focus_list();
    }

    fn prompt(self: &Rc<Self>, title: &str, message: &str, text: &str, stem: usize, ok: &str, on_ok: impl FnOnce(&Rc<App>, String) + 'static) {
        let ui = self.ui();
        ui.set_dialog_text(text.into());
        self.show_dialog(
            DialogInfo { kind: 1, title: title.into(), message: message.into(), ok_label: ok.into(), ..Default::default() },
            Pending::Prompt(Box::new(on_ok)),
        );
        ui.invoke_focus_dialog(stem as i32);
    }

    fn confirm(self: &Rc<Self>, title: &str, message: &str, ok: &str, danger: bool, on_ok: impl FnOnce(&Rc<App>) + 'static) {
        self.show_dialog(
            DialogInfo { kind: 2, title: title.into(), message: message.into(), ok_label: ok.into(), danger, ..Default::default() },
            Pending::Confirm(Box::new(on_ok)),
        );
    }

    fn info(&self, title: &str, message: &str, details: Vec<(String, String)>, icon: Image) {
        self.show_dialog(
            DialogInfo {
                kind: 3,
                title: title.into(),
                message: message.into(),
                details: ModelRc::new(VecModel::from(details.into_iter().map(|(l, v)| Detail { label: l.into(), value: v.into() }).collect::<Vec<_>>())),
                icon,
                ..Default::default()
            },
            Pending::Info,
        );
    }

    fn dialog_done(self: &Rc<Self>, ok: bool) {
        let Some(pending) = self.pending.borrow_mut().take() else { return };
        let text = self.ui().get_dialog_text().to_string();
        match pending {
            Pending::Progress(cancel) => {
                // The worker closes the card when it stops.
                cancel.store(true, Ordering::Relaxed);
                *self.pending.borrow_mut() = Some(Pending::Progress(cancel));
                return;
            }
            Pending::Prompt(f) => {
                self.hide_dialog();
                if ok {
                    f(self, text.trim().to_string());
                }
            }
            Pending::Confirm(f) => {
                self.hide_dialog();
                if ok {
                    f(self);
                }
            }
            Pending::Info => self.hide_dialog(),
        }
    }

    fn properties(self: &Rc<Self>) {
        let items = self.selected();
        let target: Option<Entry> = match items.len() {
            0 if self.on_home() => return,
            0 => list::entry_for(Path::new(&self.path())),
            1 => Some(items[0].clone()),
            _ => None,
        };
        let Some(e) = target else {
            let bytes: u64 = items.iter().filter(|e| !e.is_dir).map(|e| e.size).sum();
            self.info(
                &format!("{} items selected", items.len()),
                "",
                vec![
                    ("Contains".into(), format!("{} files, {} folders", items.iter().filter(|e| !e.is_dir).count(), items.iter().filter(|e| e.is_dir).count())),
                    ("Location".into(), self.path()),
                    ("Size of files".into(), format!("{} ({})", format::size(bytes), format::bytes(bytes))),
                ],
                assets::icon("folders/folder"),
            );
            return;
        };
        let location = Path::new(&e.path).parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
        let mut details = vec![("Type".to_string(), format::kind(&e)), ("Location".into(), location)];
        let folder = e.is_dir && !format::is_app(&e);
        details.push(("Size".into(), if folder { "Calculating…".into() } else { format!("{} ({})", format::size(e.size), format::bytes(e.size)) }));
        details.push(("Created".into(), format::date(e.birthtime)));
        details.push(("Modified".into(), format::date(e.mtime)));
        details.push(("Accessed".into(), format::date(e.atime)));
        let icon = assets::for_entry(&e);
        let name = if e.path == "/" { "Macintosh HD".to_string() } else { e.name.clone() };
        self.info(&name, "", details, icon);
        if folder {
            let path = e.path.clone();
            std::thread::spawn(move || {
                let cancel = AtomicBool::new(false);
                let s = list::folder_size(Path::new(&path), Duration::from_secs(8), &cancel);
                let _ = slint::invoke_from_event_loop(move || {
                    let Some(app) = current() else { return };
                    let ui = app.ui();
                    let d = ui.get_dialog();
                    if d.kind != 3 {
                        return;
                    }
                    let more = if s.truncated { " or more" } else { "" };
                    let size = format!("{}{more} ({})", format::size(s.bytes), format::bytes(s.bytes));
                    let contains = format!("{} files, {} folders{more}", s.files, s.folders);
                    let mut rows: Vec<Detail> = d.details.iter().collect();
                    for r in rows.iter_mut() {
                        if r.label == "Size" {
                            r.value = size.clone().into();
                        }
                    }
                    rows.insert(3, Detail { label: "Contains".into(), value: contains.into() });
                    let mut d = d;
                    d.details = ModelRc::new(VecModel::from(rows));
                    ui.set_dialog(d);
                });
            });
        }
    }

    fn about(self: &Rc<Self>) {
        self.info(
            "File Explorer",
            &format!(
                "Windows 11’s File Explorer, rebuilt natively for macOS in Rust and Slint.\n\nVersion {}\n\nCopyright © 2026 Matthew Coto. MIT License.\nWindows 11 icons from the WindowsIcons pack (HaydenReeve).",
                env!("CARGO_PKG_VERSION")
            ),
            vec![],
            Image::default(),
        );
    }

    /* ======================================================= Home */

    fn home_show(self: &Rc<Self>, which: i32) {
        {
            let mut st = self.st.borrow_mut();
            let active = st.active;
            st.tabs[active].home_which = which;
        }
        self.ui().set_home_which(which);
        self.load_home(Some(HashSet::new()));
    }

    fn load_home(self: &Rc<Self>, keep: Option<HashSet<String>>) {
        let which = self.ui().get_home_which();
        let keep = keep.unwrap_or_else(|| self.selected_paths());
        let recents = store::recent_files(&self.data, &places::home_dir(), 60);
        let list: Vec<fe_core::store::HomeEntry> = match which {
            0 => recents.clone(),
            1 => store::favorite_files(&self.data),
            _ => vec![],
        };
        {
            let mut st = self.st.borrow_mut();
            st.home_items = list.iter().map(|h| h.entry.clone()).collect();
            st.home_activity = list.iter().map(|h| (h.activity.clone(), h.accessed)).collect();
            st.home_cards = recents.iter().filter(|h| !h.entry.is_dir).take(8).map(|h| h.entry.clone()).collect();
        }
        let ui = self.ui();
        let (title, text, icon) = match which {
            0 => ("No recent files.", "Files you open in File Explorer will show up here.", "folders/recent"),
            1 => ("No favorites yet.", "Right-click a file and choose Add to Favorites to see it here.", "folders/favorites"),
            _ => ("Nothing shared with you yet.", "Files people share with you through your cloud drives will show up here.", "folders/shared"),
        };
        ui.set_home_empty_title(title.into());
        ui.set_home_empty_text(text.into());
        ui.set_home_empty_icon(assets::large(icon));
        self.render_home(Some(keep));
        self.load_card_thumbnails();
    }

    fn render_home(self: &Rc<Self>, keep: Option<HashSet<String>>) {
        let keep = keep.unwrap_or_else(|| self.selected_paths());
        let query = self.ui().get_search().to_lowercase();
        let (rows, sel) = {
            let mut st = self.st.borrow_mut();
            if !query.is_empty() {
                let pairs: Vec<(Entry, (String, f64))> = st.home_items.iter().cloned().zip(st.home_activity.iter().cloned()).filter(|(e, _)| e.name.to_lowercase().contains(query.trim())).collect();
                st.home_items = pairs.iter().map(|p| p.0.clone()).collect();
                st.home_activity = pairs.into_iter().map(|p| p.1).collect();
            }
            let sel: Vec<bool> = st.home_items.iter().map(|e| keep.contains(&e.path)).collect();
            let rows: Vec<HomeRow> = st
                .home_items
                .iter()
                .zip(&st.home_activity)
                .zip(&sel)
                .map(|((e, (_, accessed)), &s)| HomeRow {
                    name: e.name.clone().into(),
                    icon: assets::for_entry(e),
                    accessed: format::date(if *accessed > 0.0 { *accessed } else { e.mtime }).into(),
                    kind: format::kind(e).into(),
                    location: friendly_location(&e.path).into(),
                    selected: s,
                })
                .collect();
            st.home_selected = sel.clone();
            st.anchor = sel.iter().position(|&s| s);
            (rows, sel)
        };
        let _ = sel;
        self.home_rows.set_vec(rows);
        let cards: Vec<HomeCard> = {
            let st = self.st.borrow();
            st.home_cards
                .iter()
                .map(|e| HomeCard {
                    name: e.name.clone().into(),
                    location: friendly_location(&e.path).into(),
                    activity: "You opened this".into(),
                    thumb: Image::default(),
                    has_thumb: false,
                    icon: assets::large(&assets::key_for(e)),
                    selected: keep.contains(&e.path),
                })
                .collect()
        };
        self.home_cards.set_vec(cards);
        self.selection_changed();
    }

    fn sync_cards(&self) {
        let sel = self.selected_paths();
        let st = self.st.borrow();
        for (i, e) in st.home_cards.iter().enumerate() {
            if let Some(mut c) = self.home_cards.row_data(i) {
                let s = sel.contains(&e.path);
                if c.selected != s {
                    c.selected = s;
                    self.home_cards.set_row_data(i, c);
                }
            }
        }
    }

    fn load_card_thumbnails(self: &Rc<Self>) {
        let cards: Vec<(usize, String)> = self.st.borrow().home_cards.iter().enumerate().map(|(i, e)| (i, e.path.clone())).collect();
        for (i, path) in cards {
            std::thread::spawn(move || {
                #[cfg(target_os = "macos")]
                let thumb = fe_platform::thumbnail(Path::new(&path), 320);
                #[cfg(not(target_os = "macos"))]
                let thumb: Option<()> = None;
                #[cfg(target_os = "macos")]
                if let Some(px) = thumb {
                    let _ = slint::invoke_from_event_loop(move || {
                        let Some(app) = current() else { return };
                        let same = app.st.borrow().home_cards.get(i).is_some_and(|e| e.path == path);
                        if !same {
                            return;
                        }
                        if let Some(mut c) = app.home_cards.row_data(i) {
                            c.thumb = assets::from_rgba(&px);
                            c.has_thumb = true;
                            app.home_cards.set_row_data(i, c);
                        }
                    });
                }
                #[cfg(not(target_os = "macos"))]
                let _ = (thumb, i, path);
            });
        }
    }

    fn home_card_pressed(self: &Rc<Self>, i: usize, cmd: bool, shift: bool) {
        // A card is the same file as its row: select that row.
        let path = self.st.borrow().home_cards.get(i).map(|e| e.path.clone());
        let Some(path) = path else { return };
        let index = self.st.borrow().home_items.iter().position(|e| e.path == path);
        match index {
            Some(row) => self.press(row, cmd, shift),
            None => {
                let mut sel = HashSet::new();
                sel.insert(path);
                self.render_home(Some(sel));
            }
        }
    }

    fn home_card_open(self: &Rc<Self>, i: usize) {
        let e = self.st.borrow().home_cards.get(i).cloned();
        if let Some(e) = e {
            self.open_entries(vec![e]);
        }
    }

    /* ======================================================= preview */

    fn update_preview(self: &Rc<Self>) {
        let ui = self.ui();
        if !ui.get_preview_visible() {
            return;
        }
        let items = self.selected();
        let seq = {
            let mut st = self.st.borrow_mut();
            st.preview_seq += 1;
            st.preview_seq
        };
        let detail = |l: &str, v: String| Detail { label: l.into(), value: v.into() };
        let info = match items.len() {
            0 if self.on_home() => PreviewInfo { message: "Select a file to preview it.".into(), ..Default::default() },
            0 => {
                let path = self.path();
                let title = self.title_for(&self.st.borrow(), &path);
                PreviewInfo {
                    title: title.into(),
                    subtitle: "File folder".into(),
                    image: assets::large("folders/folder"),
                    details: ModelRc::new(VecModel::from(vec![detail("Contains", format::items(self.st.borrow().entries.len())), detail("Location", path)])),
                    ..Default::default()
                }
            }
            1 => {
                let e = &items[0];
                let mut details = vec![];
                if !e.is_dir {
                    details.push(detail("Size", format::size(e.size)));
                }
                details.push(detail("Date modified", format::date(e.mtime)));
                details.push(detail("Date created", format::date(e.birthtime)));
                details.push(detail("Location", Path::new(&e.path).parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default()));
                let image = if format::is_app(e) {
                    assets::finder_icon(Path::new(&e.path), 256).unwrap_or_else(|| assets::large(&assets::key_for(e)))
                } else {
                    assets::large(&assets::key_for(e))
                };
                PreviewInfo { title: e.name.clone().into(), subtitle: format::kind(e).into(), image, details: ModelRc::new(VecModel::from(details)), ..Default::default() }
            }
            n => {
                let bytes: u64 = items.iter().filter(|e| !e.is_dir).map(|e| e.size).sum();
                PreviewInfo {
                    title: format!("{n} items selected").into(),
                    image: assets::large("folders/folder"),
                    details: ModelRc::new(VecModel::from(vec![detail("Total size", format::size(bytes))])),
                    ..Default::default()
                }
            }
        };
        ui.set_preview(info);
        // Quick Look for one file: images, documents, video frames.
        if items.len() == 1 && !items[0].is_dir {
            let path = items[0].path.clone();
            std::thread::spawn(move || {
                #[cfg(target_os = "macos")]
                if let Some(px) = fe_platform::thumbnail(Path::new(&path), 512) {
                    let _ = slint::invoke_from_event_loop(move || {
                        let Some(app) = current() else { return };
                        if app.st.borrow().preview_seq != seq {
                            return;
                        }
                        let ui = app.ui();
                        let mut p = ui.get_preview();
                        p.image = assets::from_rgba(&px);
                        p.is_thumb = true;
                        ui.set_preview(p);
                    });
                }
                #[cfg(not(target_os = "macos"))]
                let _ = (path, seq);
            });
        }
    }

    /* ======================================================= keyboard */

    fn key(self: &Rc<Self>, text: &str, cmd: bool, shift: bool, alt: bool) -> bool {
        use slint::platform::Key;
        let k = |key: Key| -> bool { text == SharedString::from(key).as_str() };
        let lower = text.to_lowercase();
        let ch = |c: &str| lower == c;

        // Menus and dialogs take the keys first.
        if self.menu.borrow().is_some() {
            if k(Key::Escape) {
                self.close_menu();
            }
            return true;
        }
        if self.pending.borrow().is_some() {
            if k(Key::Escape) {
                self.dialog_done(false);
                return true;
            }
            return false;
        }

        // Tabs and panes, from anywhere.
        if cmd && !shift && ch("t") {
            self.new_tab(HOME, true);
            return true;
        }
        if cmd && !shift && ch("w") {
            let a = self.st.borrow().active;
            self.close_tab(a);
            return true;
        }
        if cmd && shift && (text == "}" || text == "]") {
            self.cycle_tab(1);
            return true;
        }
        if cmd && shift && (text == "{" || text == "[") {
            self.cycle_tab(-1);
            return true;
        }
        if cmd && !shift && text.len() == 1 && text.as_bytes()[0].is_ascii_digit() && text != "0" {
            let n = text.parse::<usize>().unwrap_or(1);
            let count = self.st.borrow().tabs.len();
            let index = if n == 9 { count - 1 } else { n - 1 };
            if index < count {
                self.activate(index);
            }
            return true;
        }
        if alt && (ch("p") || text == "π") {
            self.toggle_preview();
            return true;
        }
        if cmd && ch("l") {
            self.ui().invoke_focus_address();
            return true;
        }
        if cmd && ch("f") {
            self.ui().invoke_focus_search();
            return true;
        }
        if k(Key::Escape) {
            let ui = self.ui();
            if !ui.get_search().is_empty() {
                ui.set_search(SharedString::new());
                self.apply_filter(None);
            }
            ui.set_address(self.address_for(&self.path()).into());
            ui.invoke_focus_list();
            return true;
        }

        let n = self.count();
        let cur = self.st.borrow().anchor;
        let at = |i: usize| i.min(n.saturating_sub(1));
        match () {
            _ if k(Key::Return) && !cmd => self.open_selection(),
            _ if k(Key::DownArrow) && cmd => self.open_selection(),
            _ if k(Key::UpArrow) && cmd => self.up(),
            _ if k(Key::UpArrow) && alt => self.up(),
            _ if k(Key::LeftArrow) && alt => self.back(),
            _ if k(Key::RightArrow) && alt => self.forward(),
            _ if cmd && text == "[" => self.back(),
            _ if cmd && text == "]" => self.forward(),
            _ if k(Key::DownArrow) => self.select_only(cur.map(|c| c + 1).unwrap_or(0), shift),
            _ if k(Key::UpArrow) => self.select_only(cur.map(|c| c.saturating_sub(1)).unwrap_or(0), shift),
            _ if k(Key::Home) => self.select_only(0, shift),
            _ if k(Key::End) => self.select_only(at(n), shift),
            _ if k(Key::PageDown) => self.select_only(at(cur.unwrap_or(0) + 15), shift),
            _ if k(Key::PageUp) => self.select_only(cur.unwrap_or(0).saturating_sub(15), shift),
            _ if k(Key::Backspace) && cmd => self.delete(false),
            _ if k(Key::Backspace) => self.back(),
            _ if k(Key::Delete) => self.delete(shift),
            _ if k(Key::F2) => self.rename(),
            _ if k(Key::F5) => self.refresh(),
            _ if cmd && ch("r") => self.refresh(),
            _ if cmd && shift && ch("n") => self.new_folder(),
            _ if cmd && shift && ch("c") => self.copy_path(),
            _ if cmd && ch("c") => self.copy_selection(false),
            _ if cmd && ch("x") => self.copy_selection(true),
            _ if cmd && ch("v") => self.paste(),
            _ if cmd && ch("i") => self.properties(),
            _ if cmd && ch("a") => self.select_all(),
            _ if cmd && shift && (text == "." || text == ">") => {
                let show = !self.settings.borrow().show_hidden;
                self.set_hidden(show);
            }
            // Space is Quick Look, unless it continues a name being typed.
            _ if IS_MAC && text == " " && !cmd && !alt && self.typing_stale() => self.quick_look(),
            _ if !cmd && !alt && text.chars().count() == 1 && text.chars().all(|c| !c.is_control()) => self.type_to_select(text),
            _ => return false,
        }
        true
    }

    fn typing_stale(&self) -> bool {
        self.st.borrow().typed_at.is_none_or(|t| t.elapsed() > Duration::from_millis(900))
    }

    /// Typing a name's first letters selects it, as in Explorer.
    fn type_to_select(self: &Rc<Self>, text: &str) {
        let prefix = {
            let mut st = self.st.borrow_mut();
            let fresh = st.typed_at.is_none_or(|t| t.elapsed() > Duration::from_millis(900));
            if fresh {
                st.typed.clear();
            }
            st.typed.push_str(&text.to_lowercase());
            st.typed_at = Some(Instant::now());
            st.typed.clone()
        };
        let index = {
            let st = self.st.borrow();
            let names: Vec<&str> = if self.on_home_locked(&st) { st.home_items.iter().map(|e| e.name.as_str()).collect() } else { st.view.iter().map(|e| e.name.as_str()).collect() };
            names.iter().position(|n| n.to_lowercase().starts_with(&prefix))
        };
        if let Some(i) = index {
            self.select_only(i, false);
        }
    }
}

use menus::Cmd;
impl Cmd {
    fn spec_opt(self) -> Option<Spec> {
        self.spec()
    }
}

/// "Downloads", "Documents › Projects": where a Home item lives, from home.
pub fn friendly_location(path: &str) -> String {
    let home = places::home_dir();
    let parent = Path::new(path).parent().unwrap_or(Path::new("/"));
    match parent.strip_prefix(&home) {
        Ok(rel) if rel.as_os_str().is_empty() => name_of(&home.to_string_lossy()),
        Ok(rel) => rel.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join(" › "),
        Err(_) => parent.to_string_lossy().into_owned(),
    }
}
