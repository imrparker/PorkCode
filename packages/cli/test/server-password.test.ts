import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { isolatedEnv } from "./fixture/environment"

const entry = path.join(import.meta.dir, "../src/index.ts")
const listening = "server listening on"
const credential = /^server password [\w-]{40,}$/

const bootDeadline = 25_000

describe("serve password hygiene", () => {
  test("keeps a generated password off stdout unless --show-password asks for it", async () => {
    const hidden = await serve([])
    expect(hidden.some((line) => credential.test(line))).toBe(false)
    expect(hidden.some((line) => line.includes("--show-password"))).toBe(true)

    const shown = await serve(["--show-password"])
    expect(shown.some((line) => credential.test(line))).toBe(true)
  }, 90_000)

  test("never prints a password the caller supplied", async () => {
    const lines = await serve(["--show-password"], { PORKCODE_PASSWORD: "caller-supplied-secret" })
    expect(lines.join("\n")).not.toContain("caller-supplied-secret")
    expect(lines.some((line) => credential.test(line))).toBe(false)
  }, 90_000)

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

async function serve(args: ReadonlyArray<string>, overrides: Record<string, string> = {}) {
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
