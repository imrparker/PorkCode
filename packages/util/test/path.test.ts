import { describe, expect, test } from "bun:test"
import path from "path"
import { isWatchRestricted } from "../src/path.js"

describe("isWatchRestricted", () => {
  test("marks filesystem roots and system trees", () => {
    for (const directory of ["/", "/System", "/Library", "/private", "/Users"]) {
      expect(isWatchRestricted(directory, "/Users/tester")).toBe(true)
    }
  })

  test("marks the directory containing home and protected home subdirectories", () => {
    expect(isWatchRestricted("/home", "/home/tester")).toBe(true)
    expect(isWatchRestricted("/Users/tester/Documents", "/Users/tester")).toBe(true)
    expect(isWatchRestricted("/Users/tester/Desktop", "/Users/tester")).toBe(true)
    expect(isWatchRestricted("/Users/tester/Downloads", "/Users/tester")).toBe(true)
    expect(isWatchRestricted("/Users/tester/Library", "/Users/tester")).toBe(true)
  })

  test("normalizes Windows paths before comparing", () => {
    expect(isWatchRestricted("C:\\Users", "C:\\Users\\tester")).toBe(true)
    expect(isWatchRestricted("C:\\Users\\tester\\Documents", "C:\\Users\\tester")).toBe(true)
    expect(isWatchRestricted("C:\\Users\\tester\\Github\\repo", "C:\\Users\\tester")).toBe(false)
  })

  test("leaves home and ordinary directories unrestricted", () => {
    expect(isWatchRestricted("/Users/tester", "/Users/tester")).toBe(false)
    expect(isWatchRestricted("/Users/tester/Github/repo", "/Users/tester")).toBe(false)
    expect(isWatchRestricted("/Users/tester/Documents-ish", "/Users/tester")).toBe(false)
    expect(isWatchRestricted("/Library/Application Support", "/Users/tester")).toBe(false)
    expect(isWatchRestricted("/private/var/folders", "/Users/tester")).toBe(false)
  })

  test("still marks system trees when home is missing", () => {
    expect(isWatchRestricted("/", "")).toBe(true)
    expect(isWatchRestricted("/Users/tester/Documents", "")).toBe(false)
  })

  test("compares paths with trailing slashes like their normalized form", () => {
    expect(isWatchRestricted("/Users/", "/Users/tester")).toBe(true)
    expect(isWatchRestricted("/Users/tester/Documents/", "/Users/tester")).toBe(true)
    expect(isWatchRestricted(path.join("/Users/tester", "Documents"), "/Users/tester")).toBe(true)
  })
})
