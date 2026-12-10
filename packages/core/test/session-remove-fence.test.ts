import { describe, expect } from "bun:test"
import type { FileSystem } from "@opencode/core/filesystem"
import { eq } from "drizzle-orm"
import { Deferred, Effect, Fiber, Layer, LayerMap } from "effect"
import { Bus } from "@opencode/core/bus"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { EventSequenceTable } from "@opencode/core/event/sql"
import { Instance } from "@opencode/core/instance/service"
import { Project } from "@opencode/core/project"
import { ProjectTable } from "@opencode/core/project/sql"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionEnvironment } from "@opencode/core/session/environment"
import { SessionModelTransport } from "@opencode/core/session/model-transport"
import { SessionProjector } from "@opencode/core/session/projector"
import { SessionRunner } from "@opencode/core/session/runner/index"
import { SessionInboxTable, SessionTable } from "@opencode/core/session/sql"
import { SessionStore } from "@opencode/core/session/store"
import { LocationServiceMap } from "@opencode/core/location-services"
import type { LocationServices } from "@opencode/core/location-services"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { globalProjectNode } from "./lib/project"
import { offlineModels } from "./fixture/models"
import { testEffect } from "./lib/effect"
import { drain } from "./lib/clock"

const drained: Session.ID[] = []
// Set by the test to park `Session.remove` between awaitIdle and the Deleted projection.
let onTransportClose: Effect.Effect<void> = Effect.void

const runnerLayer = Layer.effect(
  SessionRunner.Service,
  Effect.succeed(
    SessionRunner.Service.of({
      drain: (input) =>
        Effect.sync(() => {
          drained.push(input.sessionID)
        }).pipe(Effect.as(SessionRunner.DrainResult.Complete())),
    }),
  ),
)

const transport = Layer.effect(
  SessionModelTransport.Service,
  Effect.succeed(
    SessionModelTransport.Service.of({
      bind: () => ({ execute: () => Effect.die("Unexpected WebSocket execution") }),
      close: () => onTransportClose,
      closeAll: Effect.void,
    }),
  ),
)

const locations = Layer.effect(
  LocationServiceMap.Service,
  LayerMap.make(
    () =>
      // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion
      runnerLayer as unknown as Layer.Layer<LocationServices, FileSystem.DirectoryNotFoundError>,
  ),
)

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      Bus.node,
      SessionProjector.node,
      SessionStore.node,
      SessionEnvironment.node,
      Session.node,
      SessionExecution.node,
      Instance.node,
      LocationServiceMap.node,
    ]),
    [
      Project.node.replace(globalProjectNode),
      SessionModelTransport.node.replace(transport),
      LocationServiceMap.node.replace(locations),
      offlineModels,
    ],
  ),
)

const sessionID = Session.ID.make("ses_remove_fence")

const seed = (database: Database.Interface, id: Session.ID) =>
  database.db
    .insert(ProjectTable)
    .values({ id: Project.ID.global, worktree: AbsolutePath.make("/project"), sandboxes: [] })
    .onConflictDoNothing()
    .run()
    .pipe(
      Effect.orDie,
      Effect.andThen(
        database.db
          .insert(SessionTable)
          .values({
            id,
            project_id: Project.ID.global,
            slug: id,
            directory: "/project",
            title: id,
            version: "test",
          })
          .onConflictDoNothing()
          .run()
          .pipe(Effect.orDie),
      ),
    )

const inboxRows = (database: Database.Interface, id: Session.ID) =>
  database.db
    .select({ id: SessionInboxTable.id })
    .from(SessionInboxTable)
    .where(eq(SessionInboxTable.session_id, id))
    .all()
    .pipe(Effect.orDie)

const sequenceRows = (database: Database.Interface, id: Session.ID) =>
  database.db
    .select({ seq: EventSequenceTable.seq })
    .from(EventSequenceTable)
    .where(eq(EventSequenceTable.aggregate_id, id))
    .all()
    .pipe(Effect.orDie)

describe("Session.remove execution fence", () => {
  it.effect("an input admitted during removal starts no execution and leaves no rows behind", () =>
    Effect.gen(function* () {
      drained.length = 0
      const database = yield* Database.Service
      const session = yield* Session.Service
      const execution = yield* SessionExecution.Service
      yield* seed(database, sessionID)
      const entered = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      onTransportClose = Deferred.succeed(entered, undefined).pipe(Effect.andThen(() => Deferred.await(release)))

      const removing = yield* Effect.forkScoped(session.remove(sessionID))
      // remove is parked after awaitIdle and before the Deleted projection: the race window.
      yield* Deferred.await(entered)

      yield* session.synthetic({ sessionID, text: "Late admission", resume: true })
      expect(yield* execution.isActive(sessionID)).toBe(false)

      yield* Deferred.succeed(release, undefined)
      yield* Fiber.join(removing)
      // Let any stray execution fiber finish so the row and drain assertions see its work.
      yield* drain

      expect(drained).toEqual([])
      expect(yield* inboxRows(database, sessionID)).toEqual([])
      expect(yield* sequenceRows(database, sessionID)).toEqual([])
      expect(yield* Effect.result(session.get(sessionID))).toMatchObject({ _tag: "Failure" })

      // The fence lifts with removal: a Session recreated under the same ID runs again.
      yield* seed(database, sessionID)
      yield* execution.wake(sessionID)
      yield* execution.awaitIdle(sessionID)
      expect(drained).toEqual([sessionID])
    }).pipe(Effect.ensuring(Effect.sync(() => (onTransportClose = Effect.void)))),
  )

  it.effect("a removal that fails re-wakes prompts admitted while it was fenced", () =>
    Effect.gen(function* () {
      drained.length = 0
      const database = yield* Database.Service
      const session = yield* Session.Service
      const failedID = Session.ID.make("ses_remove_failed")
      yield* seed(database, failedID)
      const entered = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      onTransportClose = Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(() => Deferred.await(release)),
        Effect.andThen(Effect.die(new Error("transport close failed"))),
      )

      const removing = yield* Effect.forkScoped(session.remove(failedID))
      // remove is parked in transport.close: the race window is still open.
      yield* Deferred.await(entered)

      yield* session.synthetic({ sessionID: failedID, text: "Late admission", resume: true })

      yield* Deferred.succeed(release, undefined)
      expect(yield* Fiber.await(removing)).toMatchObject({ _tag: "Failure" })

      // The failure handler re-wakes the surviving Session, so the admitted prompt runs.
      yield* drain
      expect(drained).toEqual([failedID])
      expect(yield* Effect.result(session.get(failedID))).toMatchObject({ _tag: "Success" })
    }).pipe(Effect.ensuring(Effect.sync(() => (onTransportClose = Effect.void)))),
  )
})