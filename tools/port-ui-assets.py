#!/usr/bin/env python3
"""Port the HTML/CSS version's glyphs and icon tables to the Rust app.

Reads   src/renderer/js/glyphs.js     (hand-drawn Segoe Fluent-style SVG glyphs)
        src/renderer/js/fileicons.js  (folder / extension / file name -> icon pack path)
Writes  crates/app/data/glyphs.json
        crates/app/data/icon-map.json

The SVG is normalised into plain path data (every command explicit, every
number separated, <rect> and <circle> turned into paths) for Slint's Path
element. The HTML/CSS version now lives on the archive/electron branch:

    git worktree add /tmp/fe-electron archive/electron
    python3 tools/port-ui-assets.py /tmp/fe-electron
"""
import re
import sys
from pathlib import Path

import json
ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT
JS = SOURCE / "src" / "renderer" / "js"
OUT = ROOT / "crates" / "app" / "data"


# ----------------------------------------------------------------- SVG paths

ARGS = {"M": 2, "L": 2, "H": 1, "V": 1, "C": 6, "S": 4, "Q": 4, "T": 2, "A": 7, "Z": 0}
NUMBER = re.compile(r"[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?")


def fmt(n: float) -> str:
    s = f"{n:.4f}".rstrip("0").rstrip(".")
    return "0" if s in ("-0", "") else s


def normalise_path(d: str) -> str:
    """Rewrite SVG path data with explicit commands and separated numbers."""
    out = []
    i, cmd = 0, None
    while i < len(d):
        c = d[i]
        if c.isspace() or c == ",":
            i += 1
            continue
        if c.isalpha():
            cmd = c
            i += 1
            if cmd.upper() == "Z":
                out.append(cmd)
                continue
        if cmd is None:
            raise ValueError(f"path starts without a command: {d!r}")
        n = ARGS[cmd.upper()]
        values = []
        while len(values) < n:
            while i < len(d) and (d[i].isspace() or d[i] == ","):
                i += 1
            # Arc flags are single digits and may be packed ("01").
            if cmd.upper() == "A" and len(values) in (3, 4):
                values.append(float(d[i]))
                i += 1
                continue
            m = NUMBER.match(d, i)
            if not m:
                raise ValueError(f"bad number at {i} in {d!r}")
            values.append(float(m.group()))
            i = m.end()
        out.append(cmd + " " + " ".join(fmt(v) for v in values))
        # Extra pairs after a moveto are linetos.
        if cmd == "M":
            cmd = "L"
        elif cmd == "m":
            cmd = "l"
    return " ".join(out)


def rect_path(a: dict) -> str:
    x, y, w, h = (float(a.get(k, 0)) for k in ("x", "y", "width", "height"))
    r = min(float(a.get("rx", 0)), w / 2, h / 2)
    if r == 0:
        return f"M {fmt(x)} {fmt(y)} H {fmt(x + w)} V {fmt(y + h)} H {fmt(x)} Z"
    arc = lambda ex, ey: f"A {fmt(r)} {fmt(r)} 0 0 1 {fmt(ex)} {fmt(ey)}"
    return " ".join([
        f"M {fmt(x + r)} {fmt(y)}", f"H {fmt(x + w - r)}", arc(x + w, y + r),
        f"V {fmt(y + h - r)}", arc(x + w - r, y + h),
        f"H {fmt(x + r)}", arc(x, y + h - r),
        f"V {fmt(y + r)}", arc(x + r, y), "Z",
    ])


def circle_path(a: dict) -> str:
    cx, cy, r = float(a["cx"]), float(a["cy"]), float(a["r"])
    return (f"M {fmt(cx - r)} {fmt(cy)} A {fmt(r)} {fmt(r)} 0 1 0 {fmt(cx + r)} {fmt(cy)} "
            f"A {fmt(r)} {fmt(r)} 0 1 0 {fmt(cx - r)} {fmt(cy)} Z")


ATTR = re.compile(r'([\w-]+)="([^"]*)"')


def parse_glyphs():
    text = (JS / "glyphs.js").read_text()
    body = text[text.index("export const glyphs = {"):text.index("};", text.index("export const glyphs = {"))]
    entry = re.compile(r"^\s*(\w+):\s*(s|f|mac|macFill)\('(.*?)'(?:,\s*'(.*?)')?\),?\s*$", re.M)
    glyphs = []
    for name, kind, markup, extra in entry.findall(body):
        if kind in ("mac", "macFill") or name.startswith("win"):
            continue    # window buttons: the native app keeps the system's own
        extra_attrs = dict(ATTR.findall(extra or ""))
        stroke = float(extra_attrs.get("stroke-width", 1.2))
        dash = extra_attrs.get("stroke-dasharray")
        parts = []
        for tag, attrs in re.findall(r"<(path|rect|circle)\b([^>]*)/?>", markup):
            a = dict(ATTR.findall(attrs))
            data = normalise_path(a["d"]) if tag == "path" else rect_path(a) if tag == "rect" else circle_path(a)
            filled = kind == "f" or (a.get("fill") == "currentColor" and a.get("stroke") == "none")
            dash_here = a.get("stroke-dasharray", dash)
            parts.append((data, filled, dash_here))
        glyphs.append((name, stroke, parts))
    return glyphs


def write_glyphs(glyphs):
    out = {}
    for name, stroke, parts in glyphs:
        out[name] = {
            "stroke": stroke,
            # Slint's Path has no dashes; the few dashed glyphs draw solid.
            "outline": " ".join(d for d, filled, _ in parts if not filled),
            "fill": " ".join(d for d, filled, _ in parts if filled),
        }
    (OUT / "glyphs.json").write_text(json.dumps(out, indent=1, sort_keys=True) + "\n")
    return len(out)


# -------------------------------------------------------------- icon tables

def parse_map(text: str, const: str) -> dict:
    start = text.index(f"const {const} = new Map(Object.entries({{")
    end = text.index("}));", start)
    block = re.sub(r"/\*.*?\*/|//[^\n]*", "", text[start:end], flags=re.S)
    pairs = re.findall(r"(?:'([^']+)'|([\w$]+))\s*:\s*'([^']+)'", block)
    out = {}
    for quoted, bare, value in pairs:
        if bare == "entries":
            continue
        out[quoted or bare] = value    # JS object literals: the last key wins
    return out


def write_icon_map():
    text = (JS / "fileicons.js").read_text()
    out = {
        "folders": parse_map(text, "SPECIAL_FOLDERS"),
        "extensions": parse_map(text, "BY_EXTENSION"),
        "names": parse_map(text, "BY_NAME"),
    }
    (OUT / "icon-map.json").write_text(json.dumps(out, indent=1, sort_keys=True) + "\n")
    return len(out["folders"]), len(out["extensions"]), len(out["names"])


def check_icons():
    """Every mapped icon must exist in the pack, at both sizes."""
    pack = ROOT / "assets" / "icons"
    if not pack.exists():
        return []
    tables = json.loads((OUT / "icon-map.json").read_text())
    missing = []
    for key in sorted({v for t in tables.values() for v in t.values()}):
        for suffix in (".png", ".32.png"):
            if not (pack / (key + suffix)).exists():
                missing.append(key + suffix)
    return missing


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    n = write_glyphs(parse_glyphs())
    f, e, m = write_icon_map()
    print(f"{n} glyphs; {f} folder, {e} extension and {m} file name icons")
    missing = check_icons()
    if missing:
        print("missing from assets/icons:", ", ".join(missing), file=sys.stderr)
        sys.exit(1)
