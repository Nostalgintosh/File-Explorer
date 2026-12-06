/**
 * Platform capability probing.
 *
 * The renderer needs to know what kind of backdrop it can actually count on.
 * macOS gives us real NSVisualEffectView vibrancy; Linux gives us window
 * transparency only when a compositor is running, and nothing at all when it
 * is not. The Liquid Glass layer degrades in three steps rather than assuming
 * blur is free.
 */
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

export const IS_MAC = process.platform === 'darwin';
export const IS_LINUX = process.platform === 'linux';
export const IS_WIN = process.platform === 'win32';

/** macOS major version, or 0 elsewhere. Tahoe (26) has system Liquid Glass. */
export function macOSMajor() {
  if (!IS_MAC) return 0;
  return Number(os.release().split('.')[0]) - 9; // Darwin 25 => macOS 26
}

/**
 * Is a compositing window manager running? Without one, Linux `transparent: true`
 * paints black instead of showing through, so we fall back to an opaque theme.
 */
async function linuxHasCompositor() {
  if (process.env.WAYLAND_DISPLAY) return true; // Wayland always composites
  try {
    // _NET_WM_CM_S0 owner exists exactly when an X11 compositor is active.
    const { stdout } = await exec('xdpyinfo', ['-ext', 'Composite'], { timeout: 1500 });
    return /Composite/i.test(stdout);
  } catch {
    return false;
  }
}

/**
 * Backdrop tier the renderer should design for:
 *   'vibrancy'    - native OS blur behind the window (macOS)
 *   'transparent' - window is see-through, we blur in CSS (Linux + compositor)
 *   'opaque'      - no transparency; use solid Mica-toned surfaces
 */
export async function backdropTier() {
  if (IS_MAC) return 'vibrancy';
  if (IS_LINUX) return (await linuxHasCompositor()) ? 'transparent' : 'opaque';
  return 'transparent';
}

/** Desktop environment name, used only for small cosmetic tweaks on Linux. */
export function desktopEnvironment() {
  if (!IS_LINUX) return null;
  return (process.env.XDG_CURRENT_DESKTOP || process.env.DESKTOP_SESSION || 'unknown').toLowerCase();
}
