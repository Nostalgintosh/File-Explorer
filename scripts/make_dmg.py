#!/usr/bin/env python3
"""Package a built app bundle into a drag-to-install disk image.

The window is 540x380 with build/background.png (+ @2x) behind 96 px icons:
the app at (135, 180) and an Applications link at (405, 180). The app icon is
the volume icon and the image is compressed as ULFO (macOS 10.11+).

The layout is written by dmgbuild, which this script installs on first use into
a private virtual environment under target/ (nothing touches the system Python).

Usage:  scripts/make_dmg.py <App.app> <out.dmg> [--volume NAME]
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VENV = ROOT / "target" / "dmg-venv"
BUILD = ROOT / "build"


def venv_python() -> Path:
    python = VENV / "bin" / "python3"
    if not python.exists():
        print("==> Installing dmgbuild into target/dmg-venv")
        subprocess.run([sys.executable, "-m", "venv", str(VENV)], check=True)
        subprocess.run([str(python), "-m", "pip", "-q", "install", "dmgbuild"], check=True)
    return python


def background(work: Path) -> Path | None:
    one, two = BUILD / "background.png", BUILD / "background@2x.png"
    if not one.exists():
        return None
    if not two.exists():
        return one
    # One TIFF holding both sizes, so Retina screens get the sharp one.
    tiff = work / "background.tiff"
    subprocess.run(["tiffutil", "-cathidpicheck", str(one), str(two), "-out", str(tiff)],
                   check=True, capture_output=True)
    return tiff


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("app", type=Path)
    parser.add_argument("dmg", type=Path)
    parser.add_argument("--volume", default="File Explorer")
    args = parser.parse_args()

    app: Path = args.app.resolve()
    if not app.is_dir():
        print(f"no app bundle at {app}", file=sys.stderr)
        return 1
    subprocess.run(["codesign", "--verify", "--deep", "--strict", str(app)], check=True)

    with tempfile.TemporaryDirectory(prefix="fe-dmg.") as tmp:
        work = Path(tmp)
        bg = background(work)
        icon = BUILD / "icon.icns"
        settings = work / "settings.py"
        lines = [
            f"files = [{str(app)!r}]",
            f"symlinks = {{'Applications': '/Applications'}}",
            "format = 'ULFO'",
            "filesystem = 'HFS+'",
            "icon_size = 96",
            "text_size = 12",
            "window_rect = ((400, 300), (540, 380))",
            "show_status_bar = show_tab_view = show_toolbar = show_pathbar = show_sidebar = False",
            f"icon_locations = {{{app.name!r}: (135, 180), 'Applications': (405, 180)}}",
        ]
        if bg:
            lines.append(f"background = {str(bg)!r}")
        if icon.exists():
            lines.append(f"icon = {str(icon)!r}")
        settings.write_text("\n".join(lines) + "\n")

        args.dmg.parent.mkdir(parents=True, exist_ok=True)
        args.dmg.unlink(missing_ok=True)
        print(f"==> Building {args.dmg.name}")
        subprocess.run([str(venv_python()), "-m", "dmgbuild", "-s", str(settings),
                        args.volume, str(args.dmg)], check=True,
                       env={**os.environ, "PYTHONIOENCODING": "utf8"})

    subprocess.run(["hdiutil", "verify", "-quiet", str(args.dmg)], check=True)
    size = args.dmg.stat().st_size / 1_048_576
    print(f"Done.  {args.dmg}  ({size:.1f} MB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
