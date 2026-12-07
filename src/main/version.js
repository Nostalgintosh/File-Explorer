/**
 * Version helpers for Check for Updates. Kept free of Electron so they can be
 * unit-tested under plain Node.
 */

/**
 * Compare dotted versions numerically: compareVersions('1.0.10', '1.0.9') > 0.
 * Anything after a '-' is a pre-release and sorts before the plain release.
 */
export function compareVersions(a, b) {
  const parse = (v) => {
    const [core, pre] = String(v).replace(/^v/i, '').split('-');
    return { nums: core.split('.').map((n) => parseInt(n, 10) || 0), pre: pre || '' };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] || 0) - (y.nums[i] || 0);
    if (d) return d;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/**
 * The version inside a release tag. Tags look like "y2027.4-SV-v1.0.2"; the
 * version is the part after the last "v". A bare "v1.2.3" or "1.2.3" works too.
 */
export function versionFromTag(tag) {
  const text = String(tag || '').trim();
  const match = text.match(/v(\d+(?:\.\d+)*(?:-[0-9A-Za-z.]+)?)$/i);
  if (match) return match[1];
  return text.replace(/^v/i, '');
}
