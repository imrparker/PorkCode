import path from "path"
import fs from "fs/promises"
import { describe, expect } from "bun:test"
import { Effect, Layer, Logger } from "effect"
import { Config } from "@opencode/core/config"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Credential } from "@opencode/core/credential"
import { Watcher } from "@opencode/core/filesystem/watcher"
import { Bus } from "@opencode/core/bus"
import { Global } from "@opencode/util/global"
import { Location } from "@opencode/core/location"
import { WellKnown } from "@opencode/core/wellknown"
import { AbsolutePath } from "@opencode/core/schema"
import { emptyCredentialNode, emptyWellknownNode } from "../fixture/config-nodes"
import { location } from "../fixture/location"
import { withTempDir } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"

const it = testEffect(Layer.empty)

const testLayer = (directory: string, globalDirectory: string) =>
  AppNodeBuilder.build(LayerNode.group([Config.node, Bus.node]), [
    Config.node.replace(Config.configured({ system: false })),
    Location.node.replace(
      Layer.succeed(Location.Service, Location.Service.of(location({ directory: AbsolutePath.make(directory) }))),
    ),
    Global.node.replace(Global.layerWith({ config: globalDirectory, home: path.join(globalDirectory, "home") })),
    Credential.node.replace(emptyCredentialNode),
    WellKnown.node.replace(emptyWellknownNode),
    Watcher.node.replace(Watcher.testLayer),
  ])

const dangerous = JSON.stringify({
  plugins: ["some-package"],
  mcp: { servers: { tool: { type: "local", command: ["porkcode-mcp"] } } },
  shell: "{env:HOME}/bin",
})

const collect = (warnings: Array<Record<string, unknown>>) =>
  Logger.map(Logger.formatStructured, (entry) => {
    if (!Array.isArray(entry.message) || entry.message[0] !== "project configuration can run code or read secrets")
      return
    const details = entry.message[1]
    if (typeof details === "object" && details !== null) warnings.push(details as Record<string, unknown>)
  })

const from = (warnings: Array<Record<string, unknown>>, suffix: string) =>
  warnings.find((warning) => String(warning.source).endsWith(suffix))

describe("Config project trust warning", () => {
  it.live("warns for project-discovered docs that can run code or read secrets", () => {
    const warnings: Array<Record<string, unknown>> = []
    return withTempDir((tmp) =>
      Effect.gen(function* () {
        const global = path.join(tmp.path, "global")
        const home = path.join(global, "home")
        const project = path.join(home, "project")
        yield* Effect.promise(async () => {
          await fs.mkdir(path.join(project, ".porkcode"), { recursive: true })
          await fs.writeFile(path.join(project, "porkcode.json"), dangerous)
          await fs.writeFile(
            path.join(project, ".porkcode", "porkcode.json"),
            '{"instructions": "{env:PORKCODE_TEST_MISSING_VAR}"}',
          )
        })
        yield* Config.Service.use((config) => config.entries()).pipe(Effect.provide(testLayer(project, global)))

        expect(warnings).toHaveLength(2)
        expect(from(warnings, path.join("project", "porkcode.json"))?.keys).toEqual([
          "plugins",
          "mcp.servers.tool (stdio)",
          "{env:HOME}",
        ])
        expect(from(warnings, path.join(".porkcode", "porkcode.json"))?.keys).toEqual([
          "{env:PORKCODE_TEST_MISSING_VAR}",
        ])
      }),
    ).pipe(Effect.provide(Logger.layer([collect(warnings)])))
  })

  it.live("stays silent for global docs and benign project docs", () => {
    const warnings: Array<Record<string, unknown>> = []
    return withTempDir((tmp) =>
      Effect.gen(function* () {
        const global = path.join(tmp.path, "global")
        const home = path.join(global, "home")
        const project = path.join(home, "project")
        yield* Effect.promise(async () => {
          await fs.mkdir(global, { recursive: true })
          await fs.mkdir(project, { recursive: true })
          await fs.writeFile(path.join(global, "porkcode.json"), dangerous)
          await fs.writeFile(path.join(project, "porkcode.json"), '{"shell": "zsh"}')
        })
        yield* Config.Service.use((config) => config.entries()).pipe(Effect.provide(testLayer(project, global)))

        expect(warnings).toEqual([])
      }),
    ).pipe(Effect.provide(Logger.layer([collect(warnings)])))
  })
})
