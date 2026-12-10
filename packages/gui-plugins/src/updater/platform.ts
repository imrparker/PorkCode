import { execFile, spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { app, autoUpdater, shell } from "electron"
import pkg from "electron-updater"
import { Effect } from "effect"
import {
  buildSwapScript,
  bundlePathFromExecutable,
  findAppBundleName,
  isApplicationsInstall,
  parseMacFeed,
} from "./darwin"
import type { Platform } from "./machine"

const updateClient = pkg.autoUpdater

const execFileAsync = promisify(execFile)

const restartTimeout = 10_000

const unpackTimeout = 120_000

// Where darwin staging leaves the verified bundle; the swap helper consumes it after the app quits.
type Staging = { dir?: string; bundle?: string }

export const make = Effect.fn("Updater.platform")(function* (channel: string) {
  const feedChannel = channel === "prod" ? "latest" : channel
  const userAgent = `porkcode/${feedChannel}/${app.getVersion()}/desktop`
  // The feed packaged builds check, named after the channel the same way electron-builder publishes it.
  const feedUrl = new URL(`https://github.com/imrparker/PorkCode/releases/download/desktop-${feedChannel}/`)
  const runFork = Effect.runForkWith(yield* Effect.context())
  const staging: Staging = {}
  updateClient.logger = {
    info: (...args) => runFork(Effect.logInfo(...args)),
    warn: (...args) => runFork(Effect.logWarning(...args)),
    error: (...args) => runFork(Effect.logError(...args)),
    debug: (...args) => runFork(Effect.logDebug(...args)),
  }
  updateClient.channel = "latest"
  updateClient.requestHeaders = { "User-Agent": userAgent }
  updateClient.allowPrerelease = false
  // Kept: beta-to-stable channel moves install a version below the running one; the retained BACKUP_NAME bundle covers the regression risk.
  updateClient.allowDowngrade = true
  updateClient.autoDownload = false
  updateClient.autoInstallOnAppQuit = process.platform === "darwin"
  yield* Effect.logInfo("auto updater configured", {
    channel: updateClient.channel,
    allowPrerelease: updateClient.allowPrerelease,
    allowDowngrade: updateClient.allowDowngrade,
    currentVersion: app.getVersion(),
  })

  return {
    checkForUpdate: Effect.tryPromise({
      try: async () => {
        const result = await updateClient.checkForUpdates()

        if (!result?.isUpdateAvailable) return undefined
        const files = result.updateInfo.files

        if (process.platform === "darwin") {
          // An install under an Applications directory updates in place: staging downloads and verifies the zip and
          // the swap helper replaces the bundle after quit, so Squirrel.Mac's signature check never applies. A
          // translocated or renamed copy — a quarantined launch from Downloads — keeps the browser fallback.
          const bundle = bundlePathFromExecutable(app.getPath("exe"))

          if (bundle && isApplicationsInstall(bundle, app.getPath("home")))
            return { mode: "restart", version: result.updateInfo.version } as const

          const download = files.find((file) => file.url.endsWith(".zip")) ?? files[0]

          if (!download) throw new Error(`Update ${result.updateInfo.version} offers no downloadable file`)

          // checkForUpdates hands back the feed's raw entries: their urls stay relative to the feed unless the feed
          // writes them absolute, and shell.openExternal rejects a URL without a scheme ("Invalid URL" on macOS).
          return {
            mode: "external",
            version: result.updateInfo.version,
            url: new URL(download.url, feedUrl).href,
          } as const
        }

        // electron-updater picks the installer whose name contains process.arch, which emulation on Windows ARM64
        // reports as x64. downloadUpdate() reads this same list, so keeping only the ARM64 installer moves the install
        // to the native build.
        const native = files.filter((file) => file.url.includes("arm64"))

        if (process.platform === "win32" && app.runningUnderARM64Translation && native.length > 0) {
          files.splice(0, files.length, ...native)
          runFork(
            Effect.logInfo("updating emulated x64 install to native ARM64", { urls: native.map((file) => file.url) }),
          )
        }

        return { mode: "restart", version: result.updateInfo.version } as const
      },
      catch: (error) => error,
    }),
    stageUpdate: (options: { readonly differential: boolean }) =>
      process.platform === "darwin" ? stageDarwinUpdate(feedUrl, staging) : stageUpdate(options),
    installAndRestart:
      process.platform === "darwin" ? installAndRestartDarwin(staging) : squirrelInstallAndRestart,
    // The browser opens the macOS release download for installs outside an Applications directory; every other
    // check returns restart mode and never reaches this.
    externalInstall: (url) => Effect.tryPromise({ try: () => shell.openExternal(url), catch: (error) => error }),
  } satisfies Platform
})

function stageUpdate(options: { readonly differential: boolean }) {
  return Effect.tryPromise({
    try: () => {
      // Only the NSIS cache goes stale: macOS refreshes its cached zip with every download and AppImage reads the
      // blockmap embedded in the running file. An emulated x64 install updates to the ARM64 installer, which cannot
      // be patched from the cached x64 one.
      updateClient.disableDifferentialDownload =
        process.platform === "win32" && (!options.differential || app.runningUnderARM64Translation)

      return updateClient.downloadUpdate()
    },
    catch: (error) => error,
  }).pipe(Effect.flatMap(unpackInstaller))
}

// Downloads the mac feed's artifact, verifies its sha512 before anything becomes an installable bundle, unpacks
// it, and clears the quarantine attribute Gatekeeper keys on. A re-stage replaces the previous one.
function stageDarwinUpdate(feedUrl: URL, staging: Staging) {
  return Effect.tryPromise({
    try: async () => {
      const feed = await fetch(new URL("latest-mac.yml", feedUrl))

      if (!feed.ok) throw new Error(`The update feed request failed with ${feed.status}`)

      const artifact = parseMacFeed(await feed.text())

      if (!artifact) throw new Error("The macOS update feed lists no artifact")

      if (staging.dir) await rm(staging.dir, { recursive: true, force: true })

      const dir = await mkdtemp(join(tmpdir(), "porkcode-update-"))

      // Recorded before the download so a failed attempt still gets cleaned up by the next one.
      staging.dir = dir

      const response = await fetch(artifact.url)

      if (!response.ok) throw new Error(`The update download failed with ${response.status}`)

      const bytes = Buffer.from(await response.arrayBuffer())

      if (createHash("sha512").update(bytes).digest("base64") !== artifact.sha512)
        throw new Error("The downloaded update failed its sha512 check")

      const zip = join(dir, "artifact.zip")

      await writeFile(zip, bytes)
      await execFileAsync("ditto", ["-x", "-k", zip, dir])

      const name = findAppBundleName(await readdir(dir))

      if (!name) throw new Error("The update archive held no app bundle")

      const bundle = join(dir, name)

      await execFileAsync("xattr", ["-dr", "com.apple.quarantine", bundle]).catch(() => {})

      staging.bundle = bundle
    },
    catch: (error) => error,
  })
}

// The NSIS installer unpacks the update beside the install directory while the app keeps running, so the
// install after the restart moves one directory into place instead of decompressing the whole app. When this
// fails, the restart still installs the update, only slower.
function unpackInstaller(files: string[]) {
  const installer = files.find((file) => file.endsWith(".exe"))

  if (process.platform !== "win32" || !app.isPackaged || !installer) return Effect.void

  return Effect.tryPromise(() =>
    execFileAsync(installer, ["--stage"], { windowsHide: true, timeout: unpackTimeout }),
  ).pipe(
    Effect.andThen(Effect.logInfo("update unpacked before restart", { installer })),
    Effect.catch((error) =>
      Effect.logWarning("update not unpacked before restart", {
        installer,
        message: error.cause instanceof Error ? error.cause.message : String(error.cause),
      }),
    ),
  )
}

// Runs the swap helper detached — it outlives the quit — then quits into it. The helper waits for the app to be
// gone before touching the bundle and aborts if it never is, so a blocked quit cannot half-swap the install.
function installAndRestartDarwin(staging: Staging) {
  return Effect.tryPromise({
    try: async () => {
      if (!staging.dir || !staging.bundle) throw new Error("The update is not staged")

      const bundle = bundlePathFromExecutable(app.getPath("exe"))

      if (!bundle) throw new Error("The running app bundle cannot be resolved")

      const script = join(tmpdir(), `porkcode-update-swap-${process.pid}.sh`)

      await writeFile(
        script,
        buildSwapScript({ pid: process.pid, bundle, staged: staging.bundle, stagingDir: staging.dir }),
      )

      spawn("/bin/bash", [script], { detached: true, stdio: "ignore" }).unref()
      app.quit()
    },
    catch: (error) => error,
  })
}

const squirrelInstallAndRestart = Effect.callback<void, Error>((resume) => {
  const cleanup = () => {
    autoUpdater.removeListener("before-quit-for-update", started)
    updateClient.removeListener("error", fail)
  }

  const started = () => {
    cleanup()
    resume(Effect.void)
  }

  const fail = (error: Error) => {
    cleanup()
    resume(Effect.fail(error))
  }

  autoUpdater.once("before-quit-for-update", started)
  updateClient.once("error", fail)

  try {
    updateClient.quitAndInstall()
  } catch (error) {
    fail(error instanceof Error ? error : new Error(String(error)))
  }

  return Effect.sync(cleanup)
}).pipe(
  Effect.timeoutOrElse({
    duration: restartTimeout,
    orElse: () =>
      Effect.logError("update restart did not start").pipe(
        Effect.andThen(Effect.fail(new Error("Update restart did not start"))),
      ),
  }),
)
