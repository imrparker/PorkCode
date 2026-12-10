import { describe, expect, test } from "bun:test"
import { PORKCODE_APP_CHANNEL, PORKCODE_CHANNEL, PORKCODE_LOCAL } from "../src/version"

// Test runs never embed the build defines.
describe("version", () => {
  test("an unbundled run keeps the local naming identity", () => {
    expect(PORKCODE_CHANNEL).toBe("local")
    expect(PORKCODE_LOCAL).toBe(true)
  })

  test("an undeclared channel reports unknown, which keeps feature flags off", () => {
    expect(PORKCODE_APP_CHANNEL).toBe("unknown")
  })
})
