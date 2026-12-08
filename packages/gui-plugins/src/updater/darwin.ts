// Pure helpers for the macOS in-place updater: reading the release feed, resolving the running bundle, and
// building the detached swap script. No Electron or Effect imports, so the update logic stays unit-testable;
// the I/O wiring lives in platform.ts.

/** Escapes a value for use inside single quotes in the generated swap script. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

/** The bundle path a macOS executable path sits in, when it follows the standard Contents/MacOS layout. */
export function bundlePathFromExecutable(executable: string): string | undefined {
  const marker = "/Contents/MacOS/"
  const index = executable.lastIndexOf(marker)

  if (index === -1) return undefined

  return executable.slice(0, index)
}

/** Whether a bundle lives in an Applications directory the swap script can replace in place. */
export function isApplicationsInstall(bundle: string, home: string): boolean {
  return bundle.startsWith("/Applications/") || bundle.startsWith(`${home}/Applications/`)
}

/** The app bundle among extracted archive entries. */
export function findAppBundleName(names: readonly string[]): string | undefined {
  return names.find((name) => name.endsWith(".app"))
}

/**
 * The artifact a mac feed lists. `make-update-feed.ts` writes the first listed entry to the feed's top-level
 * `path:` and `sha512:`, and the mac feed lists the arm64 zip alone, so those two fields are the update.
 */
export function parseMacFeed(yml: string): { url: string; sha512: string } | undefined {
  const url = /^path: *(\S+)/m.exec(yml)?.[1]
  const sha512 = /^sha512: *'?([^'\s]+)'?$/m.exec(yml)?.[1]

  if (!url || !sha512) return undefined

  return { url, sha512 }
}

/**
 * The detached helper that finishes an in-place update: waits for the running app to exit, replaces its bundle
 * with the staged one, relaunches, and cleans up. Aborts without touching anything when the app outlives the
 * wait or the staged bundle vanished, so a failed update never leaves the install half-swapped.
 */
export function buildSwapScript(input: {
  pid: number
  bundle: string
  staged: string
  stagingDir: string
}): string {
  return `#!/bin/bash
set -eu
# PorkCode in-place update helper; the updater generates and runs this detached, then quits.
deadline=$((SECONDS + 30))
while kill -0 ${input.pid} 2>/dev/null; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "PorkCode did not quit in time; update aborted" >&2
    exit 1
  fi
  sleep 0.5
done
if [ ! -d ${shellQuote(input.staged)} ]; then
  echo "the staged update is missing; update aborted" >&2
  exit 1
fi
dest="$(dirname ${shellQuote(input.bundle)})"
trash="$dest/.PorkCode-update-old"
rm -rf "$trash"
if [ -d ${shellQuote(input.bundle)} ]; then mv ${shellQuote(input.bundle)} "$trash"; fi
mv ${shellQuote(input.staged)} ${shellQuote(input.bundle)}
rm -rf "$trash"
rm -rf ${shellQuote(input.stagingDir)}
open ${shellQuote(input.bundle)}
`
}