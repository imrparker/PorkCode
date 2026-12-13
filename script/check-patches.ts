#!/usr/bin/env bun
// patchedDependencies entries whose package no longer resolves to the patched version are silently
// inert: bun.lock records only the patches it applies. Fails when a declared patch is missing from
// the lockfile, naming the entries to remove or re-target.
// Usage: bun script/check-patches.ts

import path from "node:path"

const root = path.resolve(import.meta.dir, "..")
const declared = Object.keys((await Bun.file(path.join(root, "package.json")).json()).patchedDependencies ?? {})

const lockfile = await Bun.file(path.join(root, "bun.lock")).text()
const block = /^  "patchedDependencies": \{([^}]*)\}/m.exec(lockfile)
const applied = new Set(Array.from(block?.[1].matchAll(/^    "([^"]+)":/gm), (match) => match[1]!))

const orphaned = declared.filter((key) => !applied.has(key))
if (orphaned.length > 0) {
  console.error("patchedDependencies entries bun.lock does not apply (stale version or package removed):")
  for (const key of orphaned) console.error(`- ${key}`)
  console.error("Remove the entry and its patches/ file, or re-target the resolved version, then run bun install.")
  process.exit(1)
}

console.log(`All ${declared.length} patched dependencies are applied by bun.lock`)
