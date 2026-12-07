/**
 * electron-builder afterPack hook: ad-hoc sign the packaged app.
 *
 * `mac.identity` is null (there's no Developer ID), so electron-builder skips
 * signing. That leaves a bundle whose Info.plist was edited after the Electron
 * binary was linked — Apple Silicon treats that as damaged and won't launch it.
 * An ad-hoc signature (`codesign -s -`) makes it valid on any Mac; Gatekeeper
 * still asks first-time downloaders to click Open Anyway, which the DMG's
 * background explains.
 *
 * For a universal build electron-builder packs an x64 and an arm64 copy into
 * `*-temp` folders and merges them; only the merged result is signed.
 */
const { execFileSync } = require('node:child_process');
const path = require('node:path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  if (/-temp$/.test(context.appOutDir)) return;

  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  console.log(`  • ad-hoc signing  ${path.relative(process.cwd(), app)}`);
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
};
