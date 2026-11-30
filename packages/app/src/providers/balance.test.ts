import { describe, expect, mock, test } from "bun:test"
import { dict as enDict } from "@/runtime/i18n/en"

// balance.tsx imports the catalog and language modules at the top level; stub them so this
// suite stays on the pure functions. The effect-driven hook is covered in test-browser.
mock.module("@/providers/catalog/providers", () => ({
  useProviders: () => ({
    all: () => new Map(),
    connected: () => [],
    default: () => ({}),
    ready: () => true,
    popular: () => ({ list: [], byID: () => undefined }),
  }),
}))

mock.module("@/runtime/i18n/language", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))

const { BALANCE_POLL_MS, formatTokens, formatUsd, parseBalance, porkAgentTarget } = await import("./balance")

describe("porkAgentTarget", () => {
  test("strips the /v1 suffix from the hosted base URL", () => {
    expect(porkAgentTarget({ baseURL: "https://api.porkagent.com/v1", apiKey: "pork_x" })).toEqual({
      root: "https://api.porkagent.com",
      key: "pork_x",
    })
  })

  test("strips /api/v1 as well", () => {
    expect(porkAgentTarget({ baseURL: "https://api.porkagent.com/api/v1/", apiKey: "pork_x" })?.root).toBe(
      "https://api.porkagent.com",
    )
  })

  test("keeps LAN base URLs without a suffix", () => {
    expect(porkAgentTarget({ baseURL: "http://192.168.1.5:8090", apiKey: "pork_x" })?.root).toBe(
      "http://192.168.1.5:8090",
    )
  })

  test("refuses a missing key or base URL", () => {
    expect(porkAgentTarget({ baseURL: "https://api.porkagent.com/v1" })).toBeUndefined()

    expect(porkAgentTarget({ apiKey: "pork_x" })).toBeUndefined()
  })
})

describe("formatters", () => {
  test("usd keeps two decimals", () => {
    expect(formatUsd(6.794)).toBe("$6.79")

    expect(formatUsd(10)).toBe("$10.00")
  })

  test("tokens compress", () => {
    expect(formatTokens(84200)).toBe("84.2k")
    expect(formatTokens(1_500_000)).toBe("1.5M")
    expect(formatTokens(900)).toBe("900")
  })
})

describe("parseBalance", () => {
  // Resolve the REAL en.ts templates ({{param}} substitution, same rule as the app's
  // resolveTemplate) so a renamed key or a broken placeholder fails here, not in the field.
  type DetailKey = "porkagent.balance.capped.detail" | "porkagent.balance.free.detail"

  const templates: Record<DetailKey, string> = {
    "porkagent.balance.capped.detail": enDict["porkagent.balance.capped.detail"],
    "porkagent.balance.free.detail": enDict["porkagent.balance.free.detail"],
  }

  const language = {
    t: (key: DetailKey, params?: Record<string, string | number | boolean>) => {
      const template = templates[key]

      return template.replace(/{{\s*([^}]+?)\s*}}/g, (_, rawKey: string) => {
        const value = params?.[rawKey.trim()]

        return value === undefined ? "" : String(value)
      })
    },
  }

  test("capped key (lifetime allowance) -> remaining usd figure, 'no reset'", () => {
    const value = parseBalance(
      { unlimited: false, cap_usd: 10, spent_usd: 3.21, remaining_usd: 6.79, resets_at: null },
      language,
    )

    expect(value?.kind).toBe("capped")
    expect(value?.amount).toBe("$6.79")
    expect(value?.detail).toBe("$3.21 of $10.00 spent · no reset")
  })

  test("capped key with a reset date still renders it (defensive)", () => {
    const value = parseBalance(
      { unlimited: false, cap_usd: 10, spent_usd: 3.21, remaining_usd: 6.79, resets_at: "2026-12-01T00:00:00" },
      language,
    )

    expect(value?.detail).toContain("$3.21 of $10.00 spent · resets ")
  })

  test("unlimited key -> nothing to show", () => {
    expect(parseBalance({ unlimited: true, cap_usd: null, spent_usd: 1.2, remaining_usd: null }, language)).toBeUndefined()
  })

  test("free tier -> remaining tokens figure", () => {
    const value = parseBalance(
      { free_tier: true, cap_tokens: 100000, used_tokens: 15800, remaining_tokens: 84200, resets_at: "2026-12-01T00:00:00" },
      language,
    )

    expect(value?.kind).toBe("free")
    expect(value?.amount).toBe("84.2k")
    // The token figures pass through toLocaleString() with the environment's default locale,
    // so assert the (locale-stable) template skeleton rather than the digit grouping.
    expect(value?.detail).toContain("tokens used today")
  })

  test("unrecognized body -> nothing to show", () => {
    expect(parseBalance({ error: "nope" }, language)).toBeUndefined()

    expect(parseBalance("nope", language)).toBeUndefined()
  })
})

// The poll interval is long enough to be invisible in tests.
expect(BALANCE_POLL_MS).toBeGreaterThanOrEqual(30_000)
