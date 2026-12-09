import { expect, test } from "bun:test"
import path from "node:path"
import type { JSONRPCMessage } from "@modelcontextprotocol/client"
import { Environment } from "@opencode/core/environment/index"
import { McpStdio } from "@opencode/core/mcp/stdio"
import { Global } from "@opencode/util/global"
import { Deferred, Effect, Layer, Sink, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { ExitCode, makeHandle, ProcessId } from "effect/process/ChildProcessSpawner"

const encoder = new TextEncoder()
const MiB = 1024 * 1024
const after = encoder.encode('{"jsonrpc":"2.0","method":"after"}\n')

test("resolves cwd from the workspace and expands ~ to the home directory", () => {
  const directory = path.resolve("project")
  const home = Global.Path.home

  expect(McpStdio.resolveCwd(directory, undefined)).toBe(directory)
  expect(McpStdio.resolveCwd(directory, "~")).toBe(home)
  expect(McpStdio.resolveCwd(directory, "~/tools")).toBe(path.join(home, "tools"))
  expect(McpStdio.resolveCwd(directory, "tools/server")).toBe(path.join(directory, "tools", "server"))
  expect(McpStdio.resolveCwd(directory, path.resolve("elsewhere"))).toBe(path.resolve("elsewhere"))
})

test("receives a frame between 10 and 16 MiB split into pipe-sized chunks", async () => {
  // 12 MiB sits between the SDK read buffer's 10 MiB default and our 16 MiB cap.
  const output = await read(chunks(frame(12 * MiB), 64 * 1024))

  expect(output.errors).toEqual([])
  expect(output.messages).toHaveLength(1)
  expect(output.messages[0]).toMatchObject({ jsonrpc: "2.0", id: 1 })
})

test("frames CRLF, blank lines, several messages per chunk and split UTF-8", async () => {
  const bytes = encoder.encode(
    [
      '{"jsonrpc":"2.0","method":"first","params":{"text":"héllo 🙂"}}\r\n',
      "\n",
      "  \r\n",
      "not json\n",
      '{"jsonrpc":"2.0","method":"second"}\n{"jsonrpc":"2.0","method":"third"}\r\n',
    ].join(""),
  )

  for (const size of [bytes.length, 1, 3]) {
    const output = await read(chunks(bytes, size))
    expect(output.messages).toEqual([
      { jsonrpc: "2.0", method: "first", params: { text: "héllo 🙂" } },
      { jsonrpc: "2.0", method: "second" },
      { jsonrpc: "2.0", method: "third" },
    ])
    expect(output.errors).toEqual([expect.stringContaining("Invalid MCP stdio message")])
  }
})

test("accepts a frame of exactly 16 MiB", async () => {
  // Frame sizes include the newline.
  const output = await read(chunks(frame(16 * MiB + 1), 64 * 1024))

  expect(output.errors).toEqual([])
  expect(output.messages).toEqual([expect.objectContaining({ id: 1, result: expect.anything() })])
})

test("closes the connection on a line one byte over 16 MiB", async () => {
  // stdout stays open until the process is killed, so finishing at all means the transport closed
  // itself, which is what fails the client's pending requests.
  const output = await read([...chunks(frame(16 * MiB + 2), 64 * 1024), after], { open: true })

  expect(output.errors).toEqual(["MCP server framing wrote more than 16 MiB to stdout without a message boundary"])
  expect(output.messages).toEqual([])
})

function frame(size: number) {
  const prefix = '{"jsonrpc":"2.0","id":1,"result":{"text":"'
  const suffix = '"}}\n'
  return encoder.encode(prefix + "x".repeat(size - prefix.length - suffix.length) + suffix)
}

function chunks(bytes: Uint8Array, size: number) {
  return Array.from({ length: Math.ceil(bytes.length / size) }, (_, index) =>
    bytes.subarray(index * size, (index + 1) * size),
  )
}

/** Runs the transport against a process whose stdout yields `output`, then ends or, with `open`, waits to be killed. */
async function read(output: ReadonlyArray<Uint8Array>, options?: { open: boolean }) {
  const killed = Deferred.makeUnsafe<void>()
  const messages: Array<JSONRPCMessage> = []
  const errors: Array<string> = []
  const driver = Environment.makeMemoryDriver()
  const environment = Layer.succeed(
    Environment.Service,
    Environment.Service.of({
      files: Environment.makeFiles(driver),
      spawner: ChildProcessSpawner.make(() =>
        Effect.succeed(
          makeHandle({
            pid: ProcessId(1),
            exitCode: Effect.succeed(ExitCode(0)),
            isRunning: Effect.succeed(false),
            kill: () => Deferred.succeed(killed, undefined),
            stdin: Sink.drain,
            stdout: Stream.fromIterable(output).pipe(
              Stream.concat(
                options?.open ? Stream.fromEffect(Deferred.await(killed)).pipe(Stream.drain) : Stream.empty,
              ),
            ),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
            unref: Effect.succeed(Effect.void),
          }),
        ),
      ),
    }),
  )

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const transport = yield* McpStdio.make({
          server: "framing",
          command: "unused",
          args: [],
          cwd: import.meta.dir,
          environment: {},
        })
        const closed = new Promise<void>((resolve) => (transport.onclose = resolve))
        transport.onmessage = (message) => messages.push(message)
        // stdout ending reports the exit; only framing errors matter here.
        transport.onerror = (error) => {
          if (!error.message.startsWith("MCP server process exited")) errors.push(error.message)
        }
        yield* Effect.promise(() => transport.start())
        yield* Effect.promise(() => closed)
      }).pipe(Effect.provide(environment)),
    ),
  )

  return { messages, errors }
}

async function captureSpawn(options: {
  environment: Record<string, string>
  fullEnv?: boolean
  hostEnvironment?: Record<string, string | undefined>
}) {
  const spawns: Array<ChildProcess.Command> = []
  const environment = Layer.succeed(
    Environment.Service,
    Environment.Service.of({
      files: Environment.makeFiles(Environment.makeMemoryDriver()),
      spawner: ChildProcessSpawner.make((command) => {
        spawns.push(command)
        return Effect.succeed(
          makeHandle({
            pid: ProcessId(1),
            exitCode: Effect.succeed(ExitCode(0)),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            stdin: Sink.drain,
            stdout: Stream.empty,
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
            unref: Effect.succeed(Effect.void),
          }),
        )
      }),
    }),
  )

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const transport = yield* McpStdio.make({
          server: "env-probe",
          command: "unused",
          args: [],
          cwd: import.meta.dir,
          ...options,
        })
        yield* Effect.promise(() => transport.start())
        yield* Effect.promise(() => transport.close())
      }).pipe(Effect.provide(environment)),
    ),
  )

  const command = spawns[0]
  if (!command || !ChildProcess.isStandardCommand(command)) throw new Error("Expected a standard process command")
  return command.options
}

test("hands stdio servers the allowlisted environment plus declared variables, not the host's secrets", async () => {
  const options = await captureSpawn({
    environment: { DECLARED: "1", PATH: "/declared/bin" },
    hostEnvironment: {
      PATH: "/usr/bin:/bin",
      HOME: "/home/test",
      LOGNAME: "tester",
      LANG: "en_US.UTF-8",
      LC_ALL: "C",
      XDG_CACHE_HOME: "/home/test/.cache",
      HTTPS_PROXY: "http://proxy:8080",
      http_proxy: "http://proxy:8080",
      SECRET_FOO: "not-for-you",
      ANTHROPIC_API_KEY: "sk-secret",
    },
  })

  expect(options.extendEnv).toBe(false)
  expect(options.env).toMatchObject({ PATH: "/declared/bin", HOME: "/home/test", DECLARED: "1" })
  expect(Object.keys(options.env ?? {}).sort()).toEqual([
    "DECLARED",
    "HOME",
    "HTTPS_PROXY",
    "LANG",
    "LC_ALL",
    "LOGNAME",
    "PATH",
    "XDG_CACHE_HOME",
    "http_proxy",
  ])
})

test("restores full environment passthrough with fullEnv", async () => {
  const options = await captureSpawn({
    environment: { DECLARED: "1" },
    fullEnv: true,
    hostEnvironment: { PATH: "/usr/bin:/bin", SECRET_FOO: "not-for-you" },
  })

  expect(options.extendEnv).toBe(true)
  expect(options.env).toEqual({ DECLARED: "1" })
})

test("keeps the spawner-side environment merge when the execution plane is not the host", async () => {
  const options = await captureSpawn({
    environment: { DECLARED: "1" },
    hostEnvironment: undefined,
  })

  expect(options.extendEnv).toBe(true)
  expect(options.env).toEqual({ DECLARED: "1" })
})
