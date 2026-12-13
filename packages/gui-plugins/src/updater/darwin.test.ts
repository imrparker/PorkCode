import { expect, test } from "bun:test"
import {
  backupPath,
  buildSwapScript,
  bundlePathFromExecutable,
  findAppBundleName,
  isApplicationsInstall,
  parseMacFeed,
  QUIT_TIMEOUT_SECONDS,
  shellQuote,
  swapPlan,
} from "./darwin"

test("shellQuote wraps a value in single quotes and escapes embedded ones", () => {
  expect(shellQuote("/Applications/PorkCode.app")).toBe("'/Applications/PorkCode.app'")
  expect(shellQuote("it's.app")).toBe("'it'\\''s.app'")
})

test("bundlePathFromExecutable resolves the bundle around the standard layout", () => {
  expect(bundlePathFromExecutable("/Applications/PorkCode.app/Contents/MacOS/PorkCode")).toBe("/Applications/PorkCode.app")
  expect(bundlePathFromExecutable("/private/var/T/AppTranslocation/A/d/PorkCode 2.app/Contents/MacOS/PorkCode")).toBe(
    "/private/var/T/AppTranslocation/A/d/PorkCode 2.app",
  )
  expect(bundlePathFromExecutable("/usr/local/bin/porkcode")).toBeUndefined()
})

test("isApplicationsInstall accepts both Applications locations only", () => {
  expect(isApplicationsInstall("/Applications/PorkCode.app", "/Users/dev")).toBe(true)
  expect(isApplicationsInstall("/Users/dev/Applications/PorkCode.app", "/Users/dev")).toBe(true)
  expect(isApplicationsInstall("/Users/dev/Downloads/PorkCode 2.app", "/Users/dev")).toBe(false)
  expect(isApplicationsInstall("/private/var/T/AppTranslocation/A/d/PorkCode.app", "/Users/dev")).toBe(false)
})

test("findAppBundleName picks the .app entry among the archive's files", () => {
  expect(findAppBundleName(["artifact.zip", "PorkCode.app"])).toBe("PorkCode.app")
  expect(findAppBundleName(["artifact.zip"])).toBeUndefined()
})

test("parseMacFeed reads the generator's top-level artifact fields", () => {
  const feed = [
    "version: 2026.1208.27",
    "files:",
    "  - url: https://example.test/porkcode-desktop-mac-arm64.zip",
    "    sha512: 'abc123=='",
    "    size: 282159359",
    "    blockMapSize: 296650",
    "path: https://example.test/porkcode-desktop-mac-arm64.zip",
    "sha512: 'abc123=='",
    "releaseDate: '2026-12-08T05:53:00.000Z'",
    "",
  ].join("\n")

  expect(parseMacFeed(feed)).toEqual({ url: "https://example.test/porkcode-desktop-mac-arm64.zip", sha512: "abc123==" })
})

test("parseMacFeed accepts an unquoted sha512 and ignores indented per-file entries", () => {
  expect(parseMacFeed("path: https://example.test/a.zip\nsha512: deadbeef\n")).toEqual({
    url: "https://example.test/a.zip",
    sha512: "deadbeef",
  })
  expect(parseMacFeed("version: 1.0.0\nfiles:\n  - url: x\n    sha512: 'y'\n")).toBeUndefined()
})

test("backupPath parks the replaced bundle beside the install", () => {
  expect(backupPath("/Applications/PorkCode.app")).toBe("/Applications/.PorkCode-update-old")
  expect(backupPath("/Users/dev/Applications/My App.app")).toBe("/Users/dev/Applications/.PorkCode-update-old")
  expect(backupPath("PorkCode.app")).toBe(".PorkCode-update-old")
})

test("the swap keeps the bundle it replaces until the next update collects it", () => {
  const bundle = "/Applications/PorkCode.app"
  const backup = backupPath(bundle)

  const plan = swapPlan({
    pid: 42,
    bundle,
    staged: "/var/T/porkcode-update-1/PorkCode.app",
    stagingDir: "/var/T/porkcode-update-1",
  })

  expect(plan.map((step) => step.kind)).toEqual(["wait", "require", "delete", "move", "move", "delete", "launch"])
  expect(plan[0]).toEqual({ kind: "wait", pid: 42, seconds: QUIT_TIMEOUT_SECONDS })
  expect(plan[1]).toEqual({ kind: "require", path: "/var/T/porkcode-update-1/PorkCode.app" })

  const parkedAt = plan.findIndex((step) => step.kind === "move" && step.to === backup)
  const deletions = plan.flatMap((step) => (step.kind === "delete" ? [step.path] : []))
  expect(plan.findIndex((step) => step.kind === "delete" && step.path === backup)).toBeLessThan(parkedAt)
  expect(deletions.filter((path) => path === backup)).toHaveLength(1)
  expect(deletions).toContain("/var/T/porkcode-update-1")

  expect(plan[3]).toEqual({ kind: "move", from: bundle, to: backup, skipWhenMissing: true })
  expect(plan[4]).toEqual({
    kind: "move",
    from: "/var/T/porkcode-update-1/PorkCode.app",
    to: bundle,
    skipWhenMissing: false,
  })
  expect(plan[6]).toEqual({ kind: "launch", path: bundle })
})

test("buildSwapScript waits for the app, swaps the bundle, and relaunches", () => {
  const script = buildSwapScript({
    pid: 42,
    bundle: "/Applications/PorkCode.app",
    staged: "/var/T/porkcode-update-1/PorkCode.app",
    stagingDir: "/var/T/porkcode-update-1",
  })

  expect(script).toContain("kill -0 42")
  expect(script).toContain("update aborted")
  expect(script).toContain("mv '/var/T/porkcode-update-1/PorkCode.app' '/Applications/PorkCode.app'")
  expect(script).toContain("open '/Applications/PorkCode.app'")
  expect(script).toContain("rm -rf '/var/T/porkcode-update-1'")
  // The deletion runs first: the script never removes the backup it just parked.
  expect(script.match(/\.PorkCode-update-old/g)?.length).toBe(2)
  expect(script.indexOf("rm -rf '/Applications/.PorkCode-update-old'")).toBeLessThan(
    script.indexOf("'/Applications/.PorkCode-update-old'; fi"),
  )
})

test("buildSwapScript quotes paths holding spaces and apostrophes", () => {
  const script = buildSwapScript({
    pid: 1,
    bundle: "/Users/deep/Applications/My App.app",
    staged: "/tmp/a b/PorkCode.app",
    stagingDir: "/tmp/a b",
  })

  expect(script).toContain("'/Users/deep/Applications/My App.app'")
  expect(script).toContain("'/tmp/a b/PorkCode.app'")
  expect(script).toContain("'/tmp/a b'")
  expect(script).toContain("'/Users/deep/Applications/.PorkCode-update-old'")
})