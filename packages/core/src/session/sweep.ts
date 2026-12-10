export * as SessionSweep from "./sweep.js"

import { eq, inArray, notExists, sql } from "drizzle-orm"
import { Duration, Effect, Layer, Schedule } from "effect"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { DatabaseBatch } from "../database/batch.js"
import { Database } from "../database/database.js"
import { BlobRefTable, BlobTable, InstructionBlobTable, InstructionStateTable } from "./sql.js"

const INTERVAL = Duration.hours(1)

type DatabaseService = Database.Interface["db"]

/** Deletes media blobs no `blob_ref` names; `read` already serves them as missing, so this only reclaims space. */
export const blobs = Effect.fnUntraced(function* (db: DatabaseService) {
  yield* db
    .delete(BlobTable)
    .where(
      notExists(
        db
          .select({ one: sql`1` })
          .from(BlobRefTable)
          .where(eq(BlobRefTable.hash, BlobTable.hash)),
      ),
    )
    .run()
    .pipe(Effect.orDie)
})

/**
 * Deletes instruction blobs no `instruction_state` values name. `instruction_entry` stores values inline, and
 * rewind and session deletion drop state rows without touching blobs, so orphans accumulate otherwise. The
 * reads and deletes share one transaction: content-hash dedupe makes a concurrent writer reuse a blob the
 * sweep is deleting, and committing between them would leave a state row naming a missing hash.
 */
export const instructionBlobs = Effect.fnUntraced(function* (db: DatabaseService) {
  yield* db
    .transaction(() =>
      Effect.gen(function* () {
        const states = yield* db
          .select({
            initial: InstructionStateTable.initial_values,
            current: InstructionStateTable.current_values,
          })
          .from(InstructionStateTable)
          .all()
          .pipe(Effect.orDie)
        const referenced = new Set(
          states.flatMap((state) => [...Object.values(state.initial), ...Object.values(state.current)]),
        )
        const hashes = (yield* db
          .select({ hash: InstructionBlobTable.hash })
          .from(InstructionBlobTable)
          .all()
          .pipe(Effect.orDie)).map((row) => row.hash)
        for (const batch of DatabaseBatch.batches(
          hashes.filter((hash) => !referenced.has(hash)),
          1,
        ))
          yield* db
            .delete(InstructionBlobTable)
            .where(inArray(InstructionBlobTable.hash, batch))
            .run()
            .pipe(Effect.orDie)
      }),
    )
    .pipe(Effect.orDie)
})

export const sweepNode = makeGlobalNode({
  name: "session-blob-sweep",
  layer: Layer.effectDiscard(
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      yield* Effect.gen(function* () {
        yield* blobs(db)
        yield* instructionBlobs(db)
      }).pipe(
        Effect.ignoreCause({ log: "Error", message: "Session blob sweep failed" }),
        Effect.repeat(Schedule.spaced(INTERVAL)),
        Effect.forkScoped,
      )
    }),
  ),
  deps: [Database.node],
})
