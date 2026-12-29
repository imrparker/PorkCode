import { Effect, Schema } from "effect"
import { createLocalProviderPlugin } from "./local.js"

const RemoteModel = Schema.Struct({
  id: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
})

// llama-server's /v1/models has shipped several shapes: OpenAI's `data` array (entries with `id`),
// an Ollama-style `models` array (entries with `model`/`name` and no `id`), and the hybrid of both
// that current servers answer with. It reports no per-model capabilities; tool support depends on
// the --jinja launch flag and vision on a projector file.
const Response = Schema.Struct({
  models: Schema.optional(Schema.Array(RemoteModel)),
  data: Schema.optional(Schema.Array(RemoteModel)),
})

export const make = createLocalProviderPlugin({
  id: "opencode.provider.llama-cpp",
  providerID: "llamacpp",
  name: "llama.cpp",
  origin: "http://127.0.0.1:8080",
  discover: (client) =>
    Effect.gen(function* () {
      const response = yield* client.getJson("/v1/models", Response)
      return (response.data ?? response.models ?? [])
        .map((model) => model.id || model.model || model.name)
        .filter((id): id is string => id !== undefined)
        .toSorted((a, b) => a.localeCompare(b))
        .map((id) => ({ id }))
    }),
  // Agents are llama.cpp's main use here, so models advertise tool support; a server started without
  // --jinja ignores the tools parameter and answers in plain text rather than failing.
  model: (item) => ({
    id: item.id,
    tools: true,
  }),
})

export const LlamaCppPlugin = make()
