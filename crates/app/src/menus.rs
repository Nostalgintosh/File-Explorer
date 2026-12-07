//! Menus in the declarative shape of menudefs.js: commands with a glyph,
//! accelerator text, check or radio state and submenus, separators, and the
//! cut / copy / paste / rename / share / delete strip at the top of a file's menu.

use crate::assets;
use crate::window::App;
use crate::MenuRow;
use std::collections::HashMap;
use std::rc::Rc;

pub type Action = Rc<dyn Fn(&Rc<App>)>;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Check {
    None,
    On,
    Radio,
}

#[derive(Clone)]
pub struct Cmd {
    pub label: String,
    pub glyph: Option<&'static str>,
    pub accel: String,
    pub enabled: bool,
    pub check: Check,
    pub danger: bool,
    pub action: Option<Action>,
    pub items: Option<Vec<Spec>>,
}

#[derive(Clone)]
pub enum Spec {
    Cmd(Cmd),
    Sep,
    Strip(Vec<Cmd>),
}

pub fn cmd(label: impl Into<String>) -> Cmd {
    Cmd { label: label.into(), glyph: None, accel: String::new(), enabled: true, check: Check::None, danger: false, action: None, items: None }
}

impl Cmd {
    pub fn glyph(mut self, g: &'static str) -> Self {
        self.glyph = Some(g);
        self
    }
    pub fn accel(mut self, a: impl Into<String>) -> Self {
        self.accel = a.into();
        self
    }
    pub fn enabled(mut self, on: bool) -> Self {
        self.enabled = on;
        self
    }
    pub fn checked(mut self, on: bool) -> Self {
        self.check = if on { Check::On } else { Check::None };
        self
    }
    pub fn radio(mut self, on: bool) -> Self {
        self.check = if on { Check::Radio } else { Check::None };
        self
    }
    /// Takes part in a radio group but isn't the chosen one: keeps the column.
    pub fn danger(mut self) -> Self {
        self.danger = true;
        self
    }
    pub fn on(mut self, f: impl Fn(&Rc<App>) + 'static) -> Self {
        self.action = Some(Rc::new(f));
        self
    }
    pub fn sub(mut self, items: Vec<Spec>) -> Self {
        self.items = Some(items);
        self
    }
    pub fn spec(self) -> Option<Spec> {
        Some(Spec::Cmd(self))
    }
}

pub fn sep() -> Option<Spec> {
    Some(Spec::Sep)
}

/// Drop missing entries and leading, trailing or doubled separators.
pub fn tidy(specs: Vec<Option<Spec>>) -> Vec<Spec> {
    let mut out: Vec<Spec> = Vec::new();
    for spec in specs.into_iter().flatten() {
        if matches!(spec, Spec::Sep) && matches!(out.last(), None | Some(Spec::Sep)) {
            continue;
        }
        out.push(spec);
    }
    while matches!(out.last(), Some(Spec::Sep)) {
        out.pop();
    }
    out
}

/// A menu ready to show: its rows, the actions behind them and its submenus.
pub struct Built {
    pub rows: Vec<MenuRow>,
    pub strip: Vec<MenuRow>,
    pub checks: bool,
    pub icons: bool,
    pub subs: HashMap<usize, Vec<Spec>>,
    pub height: f32,
    /// Top of each row, from the panel's top edge.
    pub tops: Vec<f32>,
}

fn row(c: &Cmd, id: String) -> MenuRow {
    MenuRow {
        id: id.into(),
        label: c.label.clone().into(),
        glyph: c.glyph.map(assets::glyph).unwrap_or_default(),
        accel: c.accel.clone().into(),
        check: match c.check {
            Check::None => 0,
            Check::On => 1,
            Check::Radio => 2,
        },
        enabled: c.enabled,
        danger: c.danger,
        separator: false,
        submenu: c.items.is_some(),
    }
}

pub fn build(specs: &[Spec], prefix: &str, actions: &mut HashMap<String, Action>) -> Built {
    let mut out = Built { rows: vec![], strip: vec![], checks: false, icons: false, subs: HashMap::new(), height: 8.0, tops: vec![] };
    for (i, spec) in specs.iter().enumerate() {
        match spec {
            Spec::Strip(buttons) => {
                for (j, b) in buttons.iter().enumerate() {
                    let id = format!("{prefix}s{j}");
                    if let Some(a) = &b.action {
                        actions.insert(id.clone(), a.clone());
                    }
                    out.strip.push(row(b, id));
                }
                out.height += 49.0;
            }
            Spec::Sep => {
                out.tops.push(out.height - 4.0);
                out.rows.push(MenuRow { separator: true, enabled: false, ..Default::default() });
                out.height += 9.0;
            }
            Spec::Cmd(c) => {
                let id = format!("{prefix}{i}");
                out.checks |= c.check != Check::None || is_group_member(specs, c);
                out.icons |= c.glyph.is_some();
                if let Some(a) = &c.action {
                    actions.insert(id.clone(), a.clone());
                }
                if let Some(items) = &c.items {
                    out.subs.insert(out.rows.len(), items.clone());
                }
                out.tops.push(out.height - 4.0);
                out.rows.push(row(c, id));
                out.height += 32.0;
            }
        }
    }
    out
}

// A radio group (Sort by's Name / Date modified / …) keeps its check column
// even though only one row carries the dot.
fn is_group_member(specs: &[Spec], _c: &Cmd) -> bool {
    specs.iter().any(|s| matches!(s, Spec::Cmd(c) if c.check != Check::None))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tidy_drops_stray_separators() {
        let t = tidy(vec![sep(), cmd("A").spec(), None, sep(), sep(), cmd("B").spec(), sep()]);
        let shape: Vec<_> = t.iter().map(|s| matches!(s, Spec::Sep)).collect();
        assert_eq!(shape, vec![false, true, false]);
    }
}
