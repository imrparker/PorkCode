import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { ServerProcess } from "../src/server-process"
import { Cause, Effect, Exit, Fiber } from "effect"
import { isolatedEnv } from "./fixture/environment"

const entry = path.join(import.meta.dir, "../src/index.ts")
const listening = "server listening on"
const credential = /^server password [\w-]{40,}$/

const bootDeadline = 25_000

// Two cold CLI boots per test; each serve() gives the child its 25s readiness deadline, and CI shares 4 vCPUs.
const SERVE_TIMEOUT = 90_000

describe("serve password hygiene", () => {
  test(
    "keeps a generated password off stdout unless --show-password asks for it",
    async () => {
      const hidden = await serve([])
      expect(hidden.some((line) => credential.test(line))).toBe(false)
      expect(hidden.some((line) => line.includes("--show-password"))).toBe(true)

      const shown = await serve(["--show-password"])
      expect(shown.some((line) => credential.test(line))).toBe(true)
    },
    SERVE_TIMEOUT,
  )

  test(
    "never prints a password the caller supplied",
    async () => {
      const lines = await serve(["--show-password"], { PORKCODE_PASSWORD: "caller-supplied-secret" })
      expect(lines.join("\n")).not.toContain("caller-supplied-secret")
      expect(lines.some((line) => credential.test(line))).toBe(false)
    },
    SERVE_TIMEOUT,
  )

  test("deletes the inherited server credentials while the server runs", async () => {
    const root = await freshHome()
    // XDG vars are captured at module import, so in-process isolation rests on PORKCODE_DB/PORKCODE_CONFIG_DIR;
    // don't add startup writes under global.data/state without extending this fixture.
    const isolated = isolatedEnv(root, {
      PORKCODE_PASSWORD: "in-process-secret",
      PORKCODE_SERVER_PASSWORD: "in-process-legacy-secret",
    })
    const previous = new Map(Object.keys(isolated).map((key) => [key, process.env[key]]))
    Object.assign(process.env, isolated)
    const lines: Array<string> = []
    const log = console.log
    console.log = (...args: Array<unknown>) => void lines.push(args.map(String).join(" "))
    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const fiber = yield* Effect.forkScoped(ServerProcess.run({ mode: "default", port: 0 }))
            const url = yield* Effect.raceFirst(
              Effect.gen(function* () {
                const deadline = Date.now() + 20_000
                for (;;) {
                  const line = lines.find((entry) => entry.startsWith(listening))
                  if (line !== undefined) return line.slice(listening.length).trim()
                  if (Date.now() >= deadline)
                    return yield* Effect.fail(
                      new Error(`serve never reported readiness: ${lines.join("\n") || "(no output)"}`),
                    )
                  yield* Effect.sleep("50 millis")
                }
              }),
              Fiber.await(fiber).pipe(
                Effect.flatMap((exit) =>
                  Effect.fail(
                    new Error(
                      `serve ended before listening${Exit.isFailure(exit) ? `: ${Cause.pretty(exit.cause)}` : ""}`,
                    ),
                  ),
                ),
              ),
            )
            const response = yield* Effect.promise(async () => {
              const deadline = Date.now() + 5_000
              for (;;) {
                try {
                  return await fetch(`${url}/api/info`)
                } catch (error) {
                  if (Date.now() >= deadline) throw error
                  await Bun.sleep(50)
                }
              }
            })
            expect(response.status).toBe(401)
            // Adoption is pinned by the subprocess test instead: Effect's default Config provider
            // snapshots process.env when first built, so a shared-process suite that resolved
            // Config before this test sets its env can never hand the in-process server the password.
            expect(process.env.PORKCODE_PASSWORD).toBeUndefined()
            expect(process.env.PORKCODE_SERVER_PASSWORD).toBeUndefined()
            yield* Fiber.interrupt(fiber)
          }),
        ),
      )
    } finally {
      console.log = log
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  test("adopts the password inherited from the environment", async () => {
    await serve([], { PORKCODE_PASSWORD: "inherited-secret" }, async (url) => {
      const unauthenticated = await fetch(`${url}/api/info`)
      expect(unauthenticated.status).toBe(401)
      const authorized = await fetch(`${url}/api/info`, {
        headers: { authorization: `Basic ${Buffer.from("opencode:inherited-secret").toString("base64")}` },
      })
      expect(authorized.status).toBe(200)
    })
  }, SERVE_TIMEOUT)

  test("documents the opt-in in help", async () => {
    const root = await freshHome()
    try {
      const child = Bun.spawn([process.execPath, "run", entry, "serve", "--help"], {
        cwd: path.join(import.meta.dir, ".."),
        env: clean(isolatedEnv(root, { PORKCODE_PASSWORD: undefined, PORKCODE_SERVER_PASSWORD: undefined })),
        stdout: "pipe",
        stderr: "pipe",
      })
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ])

      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" })
      expect(stdout).toContain("--show-password")
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})

async function serve(
  args: ReadonlyArray<string>,
  overrides: Record<string, string> = {},
  probe?: (url: string) => Promise<void>,
) {
  const root = await freshHome()
  const child = Bun.spawn([process.execPath, "run", entry, "serve", "--port", "0", ...args], {
    cwd: path.join(import.meta.dir, ".."),
    env: clean(isolatedEnv(root, { PORKCODE_PASSWORD: undefined, PORKCODE_SERVER_PASSWORD: undefined, ...overrides })),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })
  const lines: Array<string> = []
  let stderr = ""
  try {
    const reader = child.stdout.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    const deadline = setTimeout(() => child.kill(), bootDeadline)
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let newline = buffer.indexOf("\n")
        while (newline !== -1) {
          lines.push(buffer.slice(0, newline))
          buffer = buffer.slice(newline + 1)
          newline = buffer.indexOf("\n")
        }
        if (lines.some((line) => line.startsWith(listening))) break
      }
      const listeningLine = lines.find((line) => line.startsWith(listening))
      if (probe !== undefined && listeningLine !== undefined) await probe(listeningLine.slice(listening.length).trim())
    } finally {
      clearTimeout(deadline)
    }
  } finally {
    child.kill()
    const [, text] = await Promise.all([child.exited, new Response(child.stderr).text().catch(() => "")])
    stderr = text
    await fs.rm(root, { recursive: true, force: true })
  }
  if (!lines.some((line) => line.startsWith(listening)))
    throw new Error(`serve never reported readiness: ${stderr.trim() || "(no stderr)"}`)
  return lines
}

async function freshHome() {
  // Bun resolves symlinks in the entry path, so every home here is canonical.
  return fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "porkcode-server-password-")))
}

function clean(env: Record<string, string | undefined>) {
  return Object.fromEntries(Object.entries(env).filter((item): item is [string, string] => item[1] !== undefined))
}
