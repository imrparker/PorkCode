import { describe, expect } from "bun:test"
import { eq } from "drizzle-orm"
import { Effect } from "effect"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Instructions } from "@opencode/core/instructions/index"
import { Project } from "@opencode/core/project"
import { ProjectTable } from "@opencode/core/project/sql"
import { AbsolutePath } from "@opencode/core/schema"
import { SessionMessage } from "@opencode/schema/session-message"
import { SessionBlob } from "@opencode/core/session/blob"
import { SessionSchema } from "@opencode/core/session/schema"
import { SessionSweep } from "@opencode/core/session/sweep"
import {
  BlobRefTable,
  BlobTable,
  InstructionBlobTable,
  InstructionStateTable,
  SessionTable,
} from "@opencode/core/session/sql"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { testEffect } from "./lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node]), []))

const sessionID = SessionSchema.ID.make("ses_blob_sweep")

const setup = Effect.gen(function* () {
  const { db } = yield* Database.Service
  yield* db
    .insert(ProjectTable)
    .values({ id: Project.ID.global, worktree: AbsolutePath.make("/project"), sandboxes: [] })
    .run()
    .pipe(Effect.orDie)
  yield* db
    .insert(SessionTable)
    .values({
      id: sessionID,
      project_id: Project.ID.global,
      slug: "blob-sweep",
      directory: "/project",
      version: "test",
    })
    .run()
    .pipe(Effect.orDie)
  return db
})

const hash = (letter: string) => Instructions.Hash.make(letter.repeat(64).slice(0, 64))

describe("SessionSweep", () => {
  it.effect("sweeps media blobs no ref names and keeps referenced ones readable", () =>
    Effect.gen(function* () {
      const db = yield* setup
      const kept = hash("b")
      yield* db
        .insert(BlobTable)
        .values([
          { hash: hash("a"), mime: "image/png", bytes: 1, data: Buffer.from("a") },
          { hash: kept, mime: "image/png", bytes: 1, data: Buffer.from("b") },
        ])
        .run()
        .pipe(Effect.orDie)
      yield* db
        .insert(BlobRefTable)
        .values({ session_id: sessionID, message_id: SessionMessage.ID.make("msg_sweep"), hash: kept, seq: 1 })
        .run()
        .pipe(Effect.orDie)

      yield* SessionSweep.blobs(db)
      yield* SessionSweep.blobs(db)

      const remaining = yield* db.select({ hash: BlobTable.hash }).from(BlobTable).all().pipe(Effect.orDie)
      expect(remaining.map((row) => row.hash)).toEqual([kept])
      expect(yield* SessionBlob.read(db, kept)).toMatchObject({ mime: "image/png" })
      expect(yield* SessionBlob.read(db, hash("a"))).toBeUndefined()

      yield* db.delete(BlobRefTable).where(eq(BlobRefTable.hash, kept)).run().pipe(Effect.orDie)
      yield* SessionSweep.blobs(db)
      expect(yield* db.select({ hash: BlobTable.hash }).from(BlobTable).all().pipe(Effect.orDie)).toEqual([])
    }),
  )

  it.effect("sweeps instruction blobs no state names and keeps referenced ones", () =>
    Effect.gen(function* () {
      const db = yield* setup
      const [first, second, orphan] = [hash("a"), hash("b"), hash("c")]
      yield* db
        .insert(InstructionBlobTable)
        .values([
          { hash: Instructions.Hash.make(first), value: "one" },
          { hash: Instructions.Hash.make(second), value: "two" },
          { hash: Instructions.Hash.make(orphan), value: "three" },
        ])
        .run()
        .pipe(Effect.orDie)
      yield* db
        .insert(InstructionStateTable)
        .values({
          session_id: sessionID,
          epoch_start: 1,
          through_seq: 1,
          initial_values: { "test/one": first },
          current_values: { "test/two": second },
        })
        .run()
        .pipe(Effect.orDie)

      yield* SessionSweep.instructionBlobs(db)
      yield* SessionSweep.instructionBlobs(db)

      const remaining = yield* db
        .select({ hash: InstructionBlobTable.hash })
        .from(InstructionBlobTable)
        .all()
        .pipe(Effect.orDie)
      expect(remaining.map((row) => row.hash).toSorted()).toEqual([first, second].toSorted())

      // A rewind or a removed session drops the state rows; the next sweep reclaims their blobs.
      yield* db
        .delete(InstructionStateTable)
        .where(eq(InstructionStateTable.session_id, sessionID))
        .run()
        .pipe(Effect.orDie)
      yield* SessionSweep.instructionBlobs(db)
      expect(
        yield* db.select({ hash: InstructionBlobTable.hash }).from(InstructionBlobTable).all().pipe(Effect.orDie),
      ).toEqual([])
    }),
  )
})
