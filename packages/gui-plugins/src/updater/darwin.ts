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

/** Seconds the swap helper waits for the running app to quit before it aborts and touches nothing. */
export const QUIT_TIMEOUT_SECONDS = 30

/**
 * The directory entry a swap parks the bundle it replaces. It outlives the swap on purpose:
 * a power loss mid-swap or a bundle that won't launch leaves the previous install one `mv` away.
 * The next update collects it.
 */
export const BACKUP_NAME = ".PorkCode-update-old"

/** Where the swap of `bundle` parks the bundle it replaces. */
export function backupPath(bundle: string): string {
  const slash = bundle.lastIndexOf("/")

  return slash === -1 ? BACKUP_NAME : `${bundle.slice(0, slash + 1)}${BACKUP_NAME}`
}

/** One decision the swap helper carries out. */
export type SwapStep =
  | { readonly kind: "wait"; readonly pid: number; readonly seconds: number }
  | { readonly kind: "require"; readonly path: string }
  | { readonly kind: "delete"; readonly path: string }
  | { readonly kind: "move"; readonly from: string; readonly to: string; readonly skipWhenMissing: boolean }
  | { readonly kind: "launch"; readonly path: string }

/** What a swap does, in order, as data — the generated script is only a rendering of these decisions. */
export function swapPlan(input: {
  pid: number
  bundle: string
  staged: string
  stagingDir: string
}): Array<SwapStep> {
  const backup = backupPath(input.bundle)

  return [
    { kind: "wait", pid: input.pid, seconds: QUIT_TIMEOUT_SECONDS },
    { kind: "require", path: input.staged },
    // The *previous* swap's backup goes first; the one created below is never deleted here.
    { kind: "delete", path: backup },
    { kind: "move", from: input.bundle, to: backup, skipWhenMissing: true },
    { kind: "move", from: input.staged, to: input.bundle, skipWhenMissing: false },
    { kind: "delete", path: input.stagingDir },
    { kind: "launch", path: input.bundle },
  ]
}

/**
 * The detached helper that finishes an in-place update: waits for the running app to exit, replaces its bundle
 * with the staged one, and relaunches. Aborts without touching anything when the app outlives the wait or the
 * staged bundle vanished, so a failed update never leaves the install half-swapped.
 */
export function buildSwapScript(input: {
  pid: number
  bundle: string
  staged: string
  stagingDir: string
}): string {
  return [
    "#!/bin/bash",
    "set -eu",
    "# PorkCode in-place update helper; the updater generates and runs this detached, then quits.",
    ...swapPlan(input).map(renderSwapStep),
    "",
  ].join("\n")
}

function renderSwapStep(step: SwapStep): string {
  switch (step.kind) {
    case "wait":
      return `deadline=$((SECONDS + ${step.seconds}))
while kill -0 ${step.pid} 2>/dev/null; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "PorkCode did not quit in time; update aborted" >&2
    exit 1
  fi
  sleep 0.5
done`
    case "require":
      return `if [ ! -d ${shellQuote(step.path)} ]; then
  echo "the staged update is missing; update aborted" >&2
  exit 1
fi`
    case "delete":
      return `rm -rf ${shellQuote(step.path)}`
    case "move":
      return step.skipWhenMissing
        ? `if [ -d ${shellQuote(step.from)} ]; then mv ${shellQuote(step.from)} ${shellQuote(step.to)}; fi`
        : `mv ${shellQuote(step.from)} ${shellQuote(step.to)}`
    case "launch":
      return `open ${shellQuote(step.path)}`
  }
}
