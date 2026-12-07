#!/usr/bin/env python3
"""Draw the disk image's window background: a drag-to-Applications arrow, and the
one step a first-time downloader needs because the app isn't notarised.

Writes build/background.png (540x380) and build/background@2x.png.
Needs ImageMagick 7 (`magick`).
"""
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FONT = "/System/Library/Fonts/SFNS.ttf"


def draw(scale: int, out: Path) -> None:
    s = lambda n: round(n * scale)  # noqa: E731 - laid out at 1x, multiplied
    w, h = s(540), s(380)
    y, x0, x1 = s(180), s(205), s(335)  # icons sit at (135, 180) and (405, 180)
    subprocess.run([
        "magick", "-size", f"{w}x{h}", "gradient:#f6f8fc-#e3e9f3",
        "-font", FONT, "-fill", "#1b1b1f", "-pointsize", str(s(19)),
        "-gravity", "north", "-annotate", f"+0+{s(34)}", "Drag File Explorer into Applications",
        "-gravity", "northwest",
        "-stroke", "#0a5dc2", "-strokewidth", str(s(5)), "-fill", "none",
        "-draw", f"line {x0},{y} {x1 - s(10)},{y}",
        "-stroke", "none", "-fill", "#0a5dc2",
        "-draw", f"polygon {x1},{y} {x1 - s(18)},{y - s(12)} {x1 - s(18)},{y + s(12)}",
        "-fill", "#ffffffcc", "-stroke", "#d3dae6", "-strokewidth", str(max(1, s(1))),
        "-draw", f"roundrectangle {s(28)},{s(282)} {w - s(28)},{s(356)} {s(10)},{s(10)}",
        "-stroke", "none", "-fill", "#1b1b1f", "-pointsize", str(s(12)),
        "-annotate", f"+{s(46)}+{s(294)}", "Opening it the first time",
        "-fill", "#5d5d66", "-pointsize", str(s(11)),
        "-annotate", f"+{s(46)}+{s(314)}",
        "If macOS says it can’t verify File Explorer, open System Settings ▸",
        "-annotate", f"+{s(46)}+{s(331)}",
        "Privacy & Security, scroll down, and click Open Anyway. Only needed once.",
        "-density", str(72 * scale), "-units", "PixelsPerInch", str(out),
    ], check=True)


if __name__ == "__main__":
    draw(1, ROOT / "build" / "background.png")
    draw(2, ROOT / "build" / "background@2x.png")
    print("Wrote build/background.png and build/background@2x.png")
