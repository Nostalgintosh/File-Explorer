#!/usr/bin/env python3
"""Convert the WindowsIcons .ico pack into the PNGs the app draws.

Every .ico holds several frames (256, 64, 48, 32, 24, 16...). Two PNGs come out
per icon: a 256 px one for tiles and large views, and a 32 px one taken from the
pack's own hand-tuned 32 px frame where it exists, because a downscaled 256 px
bitmap looks muddy at list-row size.

Input:  extracted/WindowsIcons-main/Icons   (unzip -q -o WindowsIcons-main.zip -d extracted)
Output: assets/icons/<category>/<name>.png + <name>.32.png, assets/icons/manifest.json
Needs ImageMagick 7 (`magick`).
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "extracted" / "WindowsIcons-main" / "Icons"
OUT = ROOT / "assets" / "icons"


def frames(ico: Path) -> list[tuple[int, int]]:
    """(index, width) for every frame, largest first."""
    out = subprocess.run(["magick", "identify", str(ico)], check=True,
                         capture_output=True, text=True).stdout
    found = []
    for index, line in enumerate(out.strip().splitlines()):
        m = re.search(r"\s(\d+)x(\d+)\s", line)
        if m:
            found.append((index, int(m.group(1))))
    return sorted(found, key=lambda f: -f[1])


def frame_for(found: list[tuple[int, int]], target: int) -> int:
    """Exact size if there is one, else the smallest frame above it, else the largest."""
    for index, width in found:
        if width == target:
            return index
    above = [f for f in found if f[1] >= target]
    return (above[-1] if above else found[0])[0]


def convert(ico: Path) -> tuple[str, str] | None:
    rel = ico.relative_to(SRC).with_suffix("")
    dest = OUT / rel
    try:
        dest.parent.mkdir(parents=True, exist_ok=True)
        found = frames(ico)
        for target, suffix in ((256, ".png"), (32, ".32.png")):
            subprocess.run(["magick", f"{ico}[{frame_for(found, target)}]", "-resize",
                            f"{target}x{target}", str(dest) + suffix], check=True,
                           capture_output=True)
    except (subprocess.CalledProcessError, IndexError) as err:
        print(f"  ! {rel}: {err}", file=sys.stderr)
        return None
    category = "root" if str(rel.parent) == "." else str(rel.parent)
    return category, rel.name


def main() -> int:
    if not SRC.is_dir():
        print(f"Icon source not found at {SRC}\nRun:  unzip -q -o WindowsIcons-main.zip -d extracted",
              file=sys.stderr)
        return 1
    icons = sorted(p for p in SRC.rglob("*") if p.suffix.lower() == ".ico")
    print(f"Converting {len(icons)} icons...")
    manifest: dict[str, list[str]] = {}
    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(convert, icons))
    for result in filter(None, results):
        manifest.setdefault(result[0], []).append(result[1])
    for names in manifest.values():
        names.sort()
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2))
    failed = results.count(None)
    print(f"Done: {len(icons) - failed} converted, {failed} failed.")
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
