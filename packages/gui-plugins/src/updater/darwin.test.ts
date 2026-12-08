import { expect, test } from "bun:test"
import {
  buildSwapScript,
  bundlePathFromExecutable,
  findAppBundleName,
  isApplicationsInstall,
  parseMacFeed,
  shellQuote,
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

test("buildSwapScript waits for the app, swaps the bundle, relaunches, and cleans up", () => {
  const script = buildSwapScript({
    pid: 42,
    bundle: "/Applications/PorkCode.app",
    staged: "/var/T/porkcode-update-1/PorkCode.app",
    stagingDir: "/var/T/porkcode-update-1",
  })

  expect(script).toContain("kill -0 42")
  expect(script).toContain("update aborted")
  expect(script).toContain("mv '/var/T/porkcode-update-1/PorkCode.app' '/Applications/PorkCode.app'")
  expect(script).toContain('trash="$dest/.PorkCode-update-old"')
  expect(script).toContain("open '/Applications/PorkCode.app'")
  expect(script).toContain("rm -rf '/var/T/porkcode-update-1'")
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
})