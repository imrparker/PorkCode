import { describe, expect } from "bun:test"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Location } from "@opencode/core/location"
import { Project } from "@opencode/core/project"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionProjector } from "@opencode/core/session/projector"
import { SessionStore } from "@opencode/core/session/store"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Effect } from "effect"
import { testEffect } from "./lib/effect"
import { globalProjectNode } from "./lib/project"

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Database.node, Bus.node, SessionProjector.node, SessionStore.node, Session.node]),
    [
      Bus.node.replace(Bus.configured({ persist: true })),
      Project.node.replace(globalProjectNode),
      SessionExecution.node.replace(SessionExecution.noopLayer),
    ],
  ),
)
const location = Location.Ref.make({ directory: AbsolutePath.make("/project") })

describe("Session.list search", () => {
  it.effect("matches LIKE metacharacters literally", () =>
    Effect.gen(function* () {
      const session = yield* Session.Service
      const store = yield* SessionStore.Service
      yield* Effect.forEach(
        ["100% done", "100x done", "100 done", "a_b", "axb", "back\\slash", "backslash"],
        (title) => session.create({ location, title }),
        { discard: true },
      )
      const search = (term: string) =>
        store.list({ search: term }).pipe(Effect.map((items) => items.map((item) => item.title ?? "").toSorted()))

      expect(yield* search("100%")).toEqual(["100% done"])
      expect(yield* search("a_b")).toEqual(["a_b"])
      expect(yield* search("back\\slash")).toEqual(["back\\slash"])
      // Ordinary terms keep matching, including case-insensitively.
      expect(yield* search("DONE")).toEqual(["100 done", "100% done", "100x done"])
    }),
  )
})
