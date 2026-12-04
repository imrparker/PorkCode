import { expect } from "bun:test"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Location } from "@opencode/core/location"
import { Service as PluginService, type Interface as PluginInterface } from "@opencode/core/plugin/service"
import { PLUGIN_ACTIVATION_WAIT_MS, Rpc } from "@opencode/core/rpc"
import { AbsolutePath } from "@opencode/core/schema"
import { Deferred, Duration, Effect, Exit, Fiber, Layer, Schema } from "effect"
import { TestClock } from "effect/testing"
import { location } from "./fixture/location"
import { testEffect } from "./lib/effect"

const it = testEffect(
  AppNodeBuilder.build(Rpc.node, [
    Location.node.replace(Layer.succeed(Location.Service, location({ directory: AbsolutePath.make("/rpc-project") }))),
  ]),
)

// A plugin service whose activation settles only when `gate` opens; every other member is inert. Stands in for the
// cold-Location activation a plugin-provided RPC registration runs inside.
const activationOnly = (gate: Deferred.Deferred<void>): PluginInterface => ({
  activate: () => Effect.void,
  list: () => Effect.succeed([]),
  gui: () => Effect.succeed(undefined),
  close: () => Effect.void,
  awaitActivation: Deferred.await(gate),
  hold: () => Effect.succeed(Effect.void),
})

const Late = Rpc.define({
  id: "late",
  methods: { ping: { input: Schema.Undefined, output: Schema.String } },
  events: {},
})

it.effect("an unknown RPC waits for plugin activation, then finds the registration that lands", () =>
  Effect.gen(function* () {
    const rpc = yield* Rpc.Service
    const gate = yield* Deferred.make<void>()
    const fiber = yield* Effect.forkScoped(
      rpc.call("late", "ping", undefined).pipe(Effect.provideService(PluginService, activationOnly(gate)), Effect.exit),
    )
    // The call reaches the activation wait here; a lookup that failed immediately would already have completed.
    yield* Effect.yieldNow
    // Activation registers the RPC while the call waits, then settles.
    yield* rpc.register(Late, { ping: () => Effect.succeed("pong") })
    yield* Effect.yieldNow
    yield* Deferred.succeed(gate, undefined)
    const exit = yield* Fiber.join(fiber)
    expect(Exit.match(exit, { onSuccess: (value) => value, onFailure: () => "failed" })).toBe("pong")
  }),
)

it.effect("an RPC that is already registered never needs the plugin service", () =>
  Effect.gen(function* () {
    const rpc = yield* Rpc.Service
    yield* rpc.register(Late, { ping: () => Effect.succeed("pong") })
    expect(yield* rpc.call("late", "ping", undefined)).toBe("pong")
  }),
)

it.effect("an RPC still missing once activation settles fails as unavailable", () =>
  Effect.gen(function* () {
    const rpc = yield* Rpc.Service
    const gate = yield* Deferred.make<void>()
    yield* Deferred.succeed(gate, undefined)
    const error = yield* rpc
      .call("late", "ping", undefined)
      .pipe(Effect.provideService(PluginService, activationOnly(gate)), Effect.flip)
    expect(error).toMatchObject({ type: "rpc.unavailable" })
  }),
)

it.effect("a missing RPC fails once the bounded activation wait expires", () =>
  Effect.gen(function* () {
    const rpc = yield* Rpc.Service
    const never = yield* Deferred.make<void>()
    const fiber = yield* Effect.forkScoped(
      rpc
        .call("late", "ping", undefined)
        .pipe(Effect.provideService(PluginService, activationOnly(never)), Effect.flip),
    )
    yield* Effect.yieldNow
    // Activation never settles; the wait's own deadline still ends the call.
    yield* TestClock.adjust(Duration.millis(PLUGIN_ACTIVATION_WAIT_MS + 100))
    expect(yield* Fiber.join(fiber)).toMatchObject({ type: "rpc.unavailable" })
  }),
)