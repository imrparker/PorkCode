import { describe, expect, test } from "bun:test"
import { DateTime, Option, Schema } from "effect"
import { BoundedDateTimeUtcFromMillis, DateTimeUtcFromMillis, MaxTimestampMillis } from "../src/schema.js"

const decode = Schema.decodeUnknownOption(BoundedDateTimeUtcFromMillis)

describe("BoundedDateTimeUtcFromMillis", () => {
  test("accepts values from the epoch to the year-2100 ceiling", () => {
    expect(Schema.decodeUnknownSync(BoundedDateTimeUtcFromMillis)(0)).toEqual(DateTime.makeUnsafe(0))
    expect(Schema.decodeUnknownSync(BoundedDateTimeUtcFromMillis)(MaxTimestampMillis)).toEqual(
      DateTime.makeUnsafe(MaxTimestampMillis),
    )
  })

  test("rejects negative and far-future input the unbounded type accepts", () => {
    expect(Option.isNone(decode(-1))).toBe(true)
    expect(Option.isNone(decode(MaxTimestampMillis + 1))).toBe(true)
    expect(Schema.decodeUnknownSync(DateTimeUtcFromMillis)(-1)).toEqual(DateTime.makeUnsafe(-1))
  })

  test("round-trips through encode", () => {
    expect(Schema.encodeSync(BoundedDateTimeUtcFromMillis)(DateTime.makeUnsafe(1700000000000))).toBe(1700000000000)
  })
})
