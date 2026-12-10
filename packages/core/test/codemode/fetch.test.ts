import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { CodeMode } from "@opencode/codemode"
import { CodeModeExecution } from "@opencode/core/codemode/execution"
import { CodeModeFetch, MAX_RESPONSE_BYTES } from "@opencode/core/codemode/fetch"
import { Permission } from "@opencode/core/permission"
import { Tool } from "@opencode/core/tool"
import { Agent } from "@opencode/schema/agent"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { Effect } from "effect"
import { permissionService } from "../lib/permission"

const context = {
  sessionID: Session.ID.make("ses_codemode_fetch"),
  agent: Agent.ID.make("build"),
  messageID: SessionMessage.ID.make("msg_codemode_fetch"),
  id: Tool.CallID.make("call_codemode_fetch"),
  progress: () => Effect.void,
}

const permission = permissionService({ assert: () => Effect.void, assertNotDenied: () => Effect.void })

const chunkBytes = 1024 * 1024

const oversized = () =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      const chunk = new Uint8Array(chunkBytes).fill(0x61)
      for (let index = 0; index <= MAX_RESPONSE_BYTES / chunkBytes + 1; index++) controller.enqueue(chunk)
      controller.close()
    },
  })

let server: ReturnType<typeof Bun.serve>

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch: (request) =>
      request.url.endsWith("/small")
        ? new Response("hello", { headers: { "content-type": "text/plain" } })
        : new Response(oversized(), { headers: { "content-type": "text/plain" } }),
  })
})

afterAll(() => server.stop(true))

const run = (path: string) =>
  Effect.runPromise(
    CodeMode.make({ extensions: [CodeModeFetch.extension] })
      .execute(`const response = await fetch(${JSON.stringify(`http://127.0.0.1:${server.port}${path}`)})
        return await response.text()`)
      .pipe(
        Effect.provideService(CodeModeExecution.Service, context),
        Effect.provideService(Permission.Service, permission),
      ),
  )

describe("CodeMode fetch body bound", () => {
  test("reads a body under the cap", async () => {
    expect(await run("/small")).toMatchObject({ ok: true, value: "hello" })
  })

  test("fails a body over the cap instead of reading it whole", async () => {
    const result = await run("/big")

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.message).toContain("Response too large")
    expect(result.error.message).toContain(String(MAX_RESPONSE_BYTES))
  })
})
