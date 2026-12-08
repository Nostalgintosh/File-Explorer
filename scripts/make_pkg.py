#!/usr/bin/env python3
"""Package a built app bundle into a macOS installer package (.pkg).

Double-clicking the package opens Apple's Installer, which shows a welcome
page, the MIT license, and then copies the app into /Applications, replacing
an older File Explorer there (1.x or 2.x: same bundle id). It needs an
administrator password, like any installer that writes to /Applications.

The app is not relocatable: Installer always puts it in /Applications rather
than over a copy it finds somewhere else. One package runs on Apple silicon and
Intel Macs with macOS 13 or later.

Only Apple's own tools are used (pkgbuild, productbuild, pkgutil).

Usage:  scripts/make_pkg.py <App.app> <out.pkg> [--version X.Y.Z]
"""
from __future__ import annotations

import argparse
import html
import plistlib
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PKG_ID = "com.matthewcoto.fileexplorer.pkg"

WELCOME = """<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
body {{ font: 13px -apple-system, sans-serif; line-height: 1.45; }}
h1 {{ font-size: 18px; margin: 0 0 8px; }}
code {{ font: 12px ui-monospace, Menlo, monospace; }}
</style></head><body>
<h1>File Explorer {version}</h1>
<p>A Windows&nbsp;11–style file manager for macOS, written in Rust.
It runs on Apple silicon and Intel Macs with macOS 13 or later.</p>
<p>This installs <b>File Explorer</b> in your Applications folder. An older
File Explorer there is replaced; your settings, Favorites and Recent files are kept.</p>
<p><b>To use it in place of Finder</b>, open File Explorer and choose
<b>⋯ ▸ Use as default file browser</b>. You can switch back there at any time.</p>
</body></html>
"""

CONCLUSION = """<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
body {{ font: 13px -apple-system, sans-serif; line-height: 1.45; }}
h1 {{ font-size: 18px; margin: 0 0 8px; }}
</style></head><body>
<h1>File Explorer is installed</h1>
<p>Open it from your Applications folder or Launchpad.</p>
<p><b>First time only:</b> File Explorer isn't notarised by Apple, so macOS may
say it can't verify the app. Open <b>System Settings ▸ Privacy &amp; Security</b>,
scroll down to the message about File Explorer, and click <b>Open Anyway</b>.</p>
</body></html>
"""

DISTRIBUTION = """<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
    <title>File Explorer {version}</title>
    <welcome file="welcome.html" mime-type="text/html"/>
    <license file="LICENSE.txt" mime-type="text/plain"/>
    <conclusion file="conclusion.html" mime-type="text/html"/>
    <options customize="never" require-scripts="false" hostArchitectures="arm64,x86_64"/>
    <domains enable_anywhere="false" enable_currentUserHome="false" enable_localSystem="true"/>
    <allowed-os-versions><os-version min="13.0"/></allowed-os-versions>
    <volume-check><allowed-os-versions><os-version min="13.0"/></allowed-os-versions></volume-check>
    <choices-outline><line choice="default"><line choice="{pkg_id}"/></line></choices-outline>
    <choice id="default"/>
    <choice id="{pkg_id}" visible="false"><pkg-ref id="{pkg_id}"/></choice>
    <pkg-ref id="{pkg_id}" version="{version}" onConclusion="none">component.pkg</pkg-ref>
</installer-gui-script>
"""


def run(*args: str | Path) -> None:
    subprocess.run([str(a) for a in args], check=True)


def app_version(app: Path) -> str:
    with open(app / "Contents" / "Info.plist", "rb") as f:
        return plistlib.load(f)["CFBundleShortVersionString"]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("app", type=Path)
    ap.add_argument("out", type=Path)
    ap.add_argument("--version")
    args = ap.parse_args()

    app: Path = args.app.resolve()
    out: Path = args.out.resolve()
    version = args.version or app_version(app)
    print(f"==> Building {out.name}")

    with tempfile.TemporaryDirectory(prefix="fe-pkg-") as tmp:
        work = Path(tmp)
        root = work / "root"
        root.mkdir()
        # ditto keeps the bundle's signature, extended attributes and symlinks.
        run("/usr/bin/ditto", app, root / app.name)

        # Not relocatable: always /Applications, never over a stray copy.
        components = work / "components.plist"
        run("/usr/bin/pkgbuild", "--quiet", "--analyze", "--root", root, components)
        with open(components, "rb") as f:
            bundles = plistlib.load(f)
        for b in bundles:
            b["BundleIsRelocatable"] = False
            b["BundleIsVersionChecked"] = False
            b["BundleOverwriteAction"] = "upgrade"
        with open(components, "wb") as f:
            plistlib.dump(bundles, f)

        resources = work / "resources"
        resources.mkdir()
        (resources / "welcome.html").write_text(WELCOME.format(version=html.escape(version)), encoding="utf-8")
        (resources / "conclusion.html").write_text(CONCLUSION.format(), encoding="utf-8")
        shutil.copy(ROOT / "LICENSE", resources / "LICENSE.txt")

        component = work / "component.pkg"
        run(
            "/usr/bin/pkgbuild", "--quiet",
            "--root", root,
            "--component-plist", components,
            "--install-location", "/Applications",
            "--identifier", PKG_ID,
            "--version", version,
            component,
        )
        distribution = work / "distribution.xml"
        distribution.write_text(DISTRIBUTION.format(version=html.escape(version), pkg_id=PKG_ID), encoding="utf-8")

        out.parent.mkdir(parents=True, exist_ok=True)
        out.unlink(missing_ok=True)
        run(
            "/usr/bin/productbuild", "--quiet",
            "--distribution", distribution,
            "--resources", resources,
            "--package-path", work,
            out,
        )

    # A quick look inside: the app must be the payload.
    files = subprocess.run(["/usr/sbin/pkgutil", "--payload-files", str(out)], capture_output=True, text=True)
    if files.returncode != 0 or f"./{app.name}/Contents/Info.plist" not in files.stdout.splitlines():
        raise SystemExit(f"{out.name}: the app is missing from the package")
    size = out.stat().st_size / 1_000_000
    print(f"Done.  {out}  ({size:.1f} MB)")


if __name__ == "__main__":
    main()
