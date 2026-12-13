// Windows treats environment variable names case-insensitively, but a copied
// `{ ...process.env }` object does not. The owned E2E runner rebuilds the child
// environment from such a copy, so `SystemRoot` and `WINDIR` must be found
// whatever their spelling. Without SystemRoot, Winsock cannot initialize in the
// owned Electron process and every loopback request fails.

const WINDOWS_SYSTEM_KEYS = ["SystemRoot", "WINDIR"];

/**
 * Return the Windows system directory variables from `source` under their
 * canonical names. Names match case-insensitively; the canonical spelling wins
 * when several spellings exist. No other variable is copied.
 *
 * @param {Record<string, string | undefined>} source
 * @returns {Record<string, string>}
 */
export function windowsSystemEnv(source) {
  const result = {};
  for (const canonical of WINDOWS_SYSTEM_KEYS) {
    const wanted = canonical.toUpperCase();
    const value = source[canonical]
      || Object.entries(source).find(([key, candidate]) => key.toUpperCase() === wanted && candidate)?.[1];
    if (value) result[canonical] = value;
  }
  return result;
}