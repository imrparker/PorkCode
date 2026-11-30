import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { createRoot } from "solid-js"

// Live-hook coverage for the PorkAgent balance badge. The unit suite resolves solid-js to its
// server build, where createEffect never runs, so the effect-driven fetch lives here (the
// browser-condition suite resolves the client build, where effects run synchronously).
const providersState = {
  all: new Map<string, { id: string; options: { baseURL: string; apiKey: string } }>(),
}

mock.module("@/providers/catalog/providers", () => ({
  useProviders: () => ({
    all: () => providersState.all,
    connected: () => [],
    default: () => ({}),
    ready: () => true,
    popular: () => ({ list: [], byID: () => undefined }),
  }),
}))

mock.module("@/runtime/i18n/language", () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}))

const { usePorkAgentBalance } = await import("@/providers/balance")

describe("usePorkAgentBalance", () => {
  const originalFetch = globalThis.fetch
  const fetchCalls: Array<{ url: string; init?: RequestInit }> = []
  let respondOk = true

  beforeEach(() => {
    fetchCalls.length = 0
    respondOk = true

    // SAFETY: the hook calls fetch only with a URL string and an init, which this fake accepts.
    globalThis.fetch = ((async (input: string | URL | Request, init?: RequestInit) => {
      fetchCalls.push({ url: String(input), init })

      const body = respondOk
        ? { unlimited: false, cap_usd: 10, spent_usd: 3.21, remaining_usd: 6.79, resets_at: "2026-12-01T00:00:00" }
        : {}

      return new Response(JSON.stringify(body), { status: respondOk ? 200 : 401 })
    }) as typeof globalThis.fetch)
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    providersState.all.clear()
  })

  const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

  // Run the hook in a root, let the (mocked) fetch resolve, then assert; the root is always
  // disposed and an assertion failure propagates out of the outer promise.
  async function withBalance(fn: (balance: () => ReturnType<typeof usePorkAgentBalance>) => Promise<void>) {
    await new Promise<void>((resolve, reject) => {
      createRoot((dispose) => {
        const balance = usePorkAgentBalance(() => undefined)

        void (async () => {
          await settle()

          try {
            await fn(() => balance())
          } finally {
            dispose()
          }
        })().then(resolve, reject)
      })
    })
  }

  test("polls the panel with the provider's own key and shows the remainder", async () => {
    providersState.all.set("porkagent", {
      id: "porkagent",
      options: { baseURL: "https://api.porkagent.com/v1", apiKey: "pork_test" },
    })

    await withBalance(async (balance) => {
      expect(balance()?.amount).toBe("$6.79")
      expect(balance()?.kind).toBe("capped")
      expect(fetchCalls[0]?.url).toBe("https://api.porkagent.com/api/v1/balance")
      expect(fetchCalls[0]?.init?.headers).toEqual({ authorization: "Bearer pork_test" })
    })
  })

  test("stays hidden without a PorkAgent provider", async () => {
    await withBalance(async (balance) => {
      expect(balance()).toBeUndefined()

      expect(fetchCalls).toHaveLength(0)
    })
  })

  test("stays hidden when the panel answers 401", async () => {
    respondOk = false

    providersState.all.set("porkagent", {
      id: "porkagent",
      options: { baseURL: "https://api.porkagent.com/v1", apiKey: "pork_bad" },
    })

    await withBalance(async (balance) => {
      expect(balance()).toBeUndefined()
    })
  })
})
