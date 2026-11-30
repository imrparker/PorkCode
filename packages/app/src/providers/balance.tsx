/* oxlint-disable anti-slop/no-runtime-typeof, anti-slop/no-unknown-parameters, anti-slop/no-unsafe-dictionary-type, anti-slop/require-safety-comment-for-type-assertion -- this module decodes opaque external JSON at its I/O boundary: the provider's `options` rest record and the panel's /api/v1/balance response */
import { Show, createEffect, createSignal, onCleanup, type Accessor } from "solid-js"
import { useProviders } from "@/providers/catalog/providers"
import { useLanguage } from "@/runtime/i18n/language"

/**
 * Remaining allowance for the PorkAgent panel, shown as a quiet badge next to the model
 * chip. The panel prices every request against the Opus 4.8 rate card and meters it per key
 * (a LIFETIME USD allowance - it never resets, so `resets_at` is null) or per IP for keyless
 * traffic (the free tier's daily token cap, which keeps its midnight reset). This hook polls
 * GET {root}/api/v1/balance with the same Bearer key the provider already sends, so no
 * protocol change is needed - only the panel answering CORS for the app origin.
 *
 * The badge hides itself when there is nothing to show: no PorkAgent provider configured, the
 * key has no allowance (`unlimited: true`), the panel is unreachable, or the request failed.
 */

export const BALANCE_POLL_MS = 60_000

export type PorkAgentBalance = {
  readonly kind: "capped" | "free"
  /** pre-formatted figure, e.g. "$6.79" or "84.2k" */
  readonly amount: string
  /** tooltip with the full context (spent of cap, reset time) */
  readonly detail: string
}

type Translator = {
  readonly t: (
    key: "porkagent.balance.capped.detail" | "porkagent.balance.free.detail",
    params?: Record<string, string | number | boolean>,
  ) => string | undefined
}

/**
 * The provider's `settings` (local.ts) are exactly { baseURL, provider, apiKey } and arrive at
 * the app as the catalog's `options`. baseURL is the OpenAI-compatible root, e.g.
 * https://api.porkagent.com/v1 or a LAN variant without any suffix - the panel's balance
 * endpoint lives one level up, so the (api/)v1 suffix is stripped the same way the provider
 * plugin does it (stripPathSuffix in porkagent.ts).
 */
export function porkAgentTarget(options: Record<string, unknown>) {
  const raw = typeof options.baseURL === "string" && options.baseURL.length > 0 ? options.baseURL : undefined
  const key = typeof options.apiKey === "string" && options.apiKey.length > 0 ? options.apiKey : undefined

  if (!raw || !key) return undefined

  const root = raw.replace(/\/+(?:api\/)?v1\/*$/i, "")

  if (!root) return undefined

  return { root, key }
}

export function formatUsd(value: number) {
  return "$" + value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export function formatTokens(value: number) {
  if (value >= 1e6) return (value / 1e6).toFixed(1).replace(/\.0$/, "") + "M"

  if (value >= 1000) return (value / 1000).toFixed(1).replace(/\.0$/, "") + "k"

  return String(Math.round(value))
}

type CappedBody = {
  unlimited?: boolean
  cap_usd?: number
  spent_usd?: number
  remaining_usd?: number
  resets_at?: string
}

type FreeBody = {
  free_tier?: boolean
  cap_tokens?: number
  used_tokens?: number
  remaining_tokens?: number
  resets_at?: string
}

/** Turn a /api/v1/balance body into badge copy (or undefined when there is nothing to show). */
export function parseBalance(body: unknown, language: Translator) {
  if (typeof body !== "object" || body === null) return undefined

  const free = body as FreeBody

  if (free.free_tier === true && typeof free.remaining_tokens === "number") {
    const detail = language.t("porkagent.balance.free.detail", {
      used: (free.used_tokens ?? 0).toLocaleString(),
      cap: (free.cap_tokens ?? 0).toLocaleString(),
      at: free.resets_at ? new Date(free.resets_at).toLocaleString() : "",
    })

    // A missing i18n key would leave the badge with no tooltip; stay hidden instead.
    if (detail === undefined) return undefined

    return { kind: "free" as const, amount: formatTokens(free.remaining_tokens), detail }
  }

  const capped = body as CappedBody

  if (capped.unlimited === true) return undefined

  if (typeof capped.remaining_usd === "number") {
    // The key cap is a LIFETIME allowance: `resets_at` is null, so the tooltip says
    // "no reset" instead of dangling a "resets " with nothing after it.
    const detail = language.t("porkagent.balance.capped.detail", {
      spent: formatUsd(capped.spent_usd ?? 0),
      cap: formatUsd(capped.cap_usd ?? 0),
      at: capped.resets_at ? "resets " + new Date(capped.resets_at).toLocaleString() : "no reset",
    })

    // A missing i18n key would leave the badge with no tooltip; stay hidden instead.
    if (detail === undefined) return undefined

    return { kind: "capped" as const, amount: formatUsd(capped.remaining_usd), detail }
  }

  return undefined
}

export function usePorkAgentBalance(directory: Accessor<string | undefined>) {
  const providers = useProviders(directory)
  const language = useLanguage()
  const [balance, setBalance] = createSignal<PorkAgentBalance | undefined>()

  createEffect(() => {
    // providerID is the gate: only the panel plugin is ever "porkagent", and it works for LAN
    // base URLs where a hostname check would fail.
    const entry = providers.all().get("porkagent")
    const target = entry ? porkAgentTarget(entry.options) : undefined

    if (!target) {
      setBalance(undefined)

      return
    }

    let active = true

    const load = () => {
      void fetch(`${target.root}/api/v1/balance`, { headers: { authorization: `Bearer ${target.key}` } })
        .then((response) => (response.ok ? response.json() : undefined))
        .then((body) => {
          if (!active) return

          setBalance(parseBalance(body, language))
        })
        .catch(() => {
          // Panel down, CORS misconfigured, tunnel cold: the badge simply stays hidden.
          if (active) setBalance(undefined)
        })
    }

    load()

    const timer = setInterval(load, BALANCE_POLL_MS)

    onCleanup(() => {
      active = false

      clearInterval(timer)
    })
  })

  return balance
}

export function PorkAgentBalanceBadge(props: { balance: Accessor<PorkAgentBalance | undefined> }) {
  const language = useLanguage()

  return (
    <Show when={props.balance()}>
      {(value) => (
        <span
          class="flex shrink-0 items-center rounded-md px-1.5 text-[11px] leading-none text-v2-text-text-faint tabular-nums"
          style={{ height: "20px" }}
          title={value().detail}
        >
          {language.t(`porkagent.balance.${value().kind}`, { amount: value().amount })}
        </span>
      )}
    </Show>
  )
}
