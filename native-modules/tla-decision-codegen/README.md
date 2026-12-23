# @onekeyfe/tla-decision-codegen

Turn a finite [TLA+ policy](examples/Delivery.tla) into a [versioned decision table](examples/generated/DeliveryDecisions.json).
The build embeds the table and a machine runtime in [TypeScript](examples/generated/DeliveryDecisions.ts),
[Swift](examples/generated/DeliveryDecisions.swift) and [Kotlin](examples/generated/DeliveryDecisions.kt).
The app needs no JSON asset, parser, Java or npm runtime dependency.

## Setup

Install the package as a dev dependency in a Node 20+ project. Run the CLI
through your package manager so the project's tsc is on PATH. The standalone
JSON build uses Node alone. Evaluating TLA+ also requires Java, tested on 17.
For full verification install tsc, swiftc and kotlinc. The example was tested
using TypeScript 5.9, Swift 6 and Kotlin/JVM 2.3.21 on macOS.

Use trusted policies in unprivileged jobs. Point TLA2TOOLS_JAR at an existing
TLC 1.7.4 jar or fetch it using the commands below. The CLI checks the
pinned SHA-256 before starting Java.

```sh
export TLA2TOOLS_JAR="$PWD/tla2tools.jar"
curl -fsSL --retry 3 https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar -o "$TLA2TOOLS_JAR"
```

## Author and build

Start with the example as formal/Delivery.tla. Keep Decide deterministic and
write ValidDecision independently. Use up to 512 state/event pairs. See
[the contract](docs/SPEC.md) for identifiers, domains and failure modes.

```sh
yarn tla-decisions generate formal/Delivery.tla --out generated
```

This performs both of the following steps. The split form lets another
repository build from the same JSON without installing TLC.

```sh
yarn tla-decisions export formal/Delivery.tla --out generated
yarn tla-decisions build generated/DeliveryDecisions.json --out generated
```

The JSON fixes the schema version, start state, three sorted domains and the
complete state/event matrix. Each entry contains nextState and effect. Preserve
the canonical bytes and exclude the generated directory from formatters.
Keep the TLA+ policy and all four artifacts under version control.

Include the generated Swift and Kotlin files in their targets and import the
TypeScript module. Kotlin uses generated.decisions by default. For a custom
namespace pass the same --kotlin-package to generation and CI.

## Register platform actions

The generated enum cases identify decisions. The host supplies actual functions
for one transaction through the generated Actions contract. Each platform binds
its own storage, downloader and verifier. No global registration or cross-language
callback is needed.

```ts
import { type Actions, DeliveryDecisions as Policy, Event } from './generated/DeliveryDecisions';

const actions = {
  async onPersistFallback() {
    return (await store.saveFallback(target)) ? Event.Persisted : Event.WriteFailed;
  },
  async onDownloadFull() {
    await downloader.start(target);
    return null;
  },
  async onVerify() {
    await verifier.start(target);
    return null;
  },
} satisfies Actions;

const machine = new Policy.Machine(actions);
const state = await machine.send(Event.BaseMissing);
```

Create one machine per transaction. It starts at the policy's Start state.
Each send awaits a handler, commits the resulting state and automatically
processes the returned event. When a handler returns null or nil, or the
effect is None, send returns the current state. The next send continues
from that state. Do not call send recursively from an action.

| Target | Register once | Send an event |
| --- | --- | --- |
| [TypeScript](examples/registration/demo.ts) | `const machine = new Policy.Machine(actions)` | `await machine.send(Event.BaseMissing)` |
| [Swift](examples/registration/main.swift) | `let machine = Policy.Machine(actions: actions)` | `try await machine.send(.BaseMissing)` |
| [Kotlin](examples/registration/Demo.kt) | `val machine = Policy.Machine(actions)` | `machine.send(Policy.Event.BaseMissing)` |

Run `yarn workspace @onekeyfe/tla-decision-codegen demo` in app-modules.
Each example calls send once per transaction. A simulated successful write
returns Persisted and triggers exactly one download. WriteFailed stops with
zero downloads. Full means the request was handed to the downloader. It does
not mean the new version has been installed.

## Runtime behavior

The generator embeds the [runtime templates](runtime) in each module.
Business code only binds actions and sends events. There is no separate
event pump, npm runtime import or JSON asset to bundle.

- Read the last committed state through `machine.state` (await it on Swift).
  An overlapping or reentrant send fails with Busy. Return an event from
  the handler to continue the current chain.
- Expected outcomes such as WriteFailed should be events. An unexpected
  exception propagates to the caller. Earlier completed steps are retained.
- `machine.cancel()` (await on Swift) discards a pending handler's result.
  The handler must still return or throw. Bound and cancel actual I/O in
  your adapter. Reconcile writes before retrying.
- Each send is limited to 512 steps by default. Pass maxSteps to the
  constructor to adjust the limit. No extra handler runs after exhaustion.
- The state is in memory. After restart, use observed durable facts to
  drive recovery in the policy. Never persist enum ordinals.

## Consumer CI

Run checks on the committed files before regenerating anything.

```sh
# Fast preflight with Node and Java
yarn tla-decisions check formal/Delivery.tla --out generated

# Full gate with all three compilers. Includes the preflight checks.
yarn tla-decisions verify formal/Delivery.tla --out generated
```

Both commands evaluate every input with TLC, compare the decoded JSON to
those results and reject byte drift in JSON and source. Verify compiles the
checked files in isolation and compares the actual outputs with the original
TLC vectors. It exercises the initial state, all pairs and each effect with
a probe handler. It also sends every event from Start, allows the first handler
to produce a follow-up event and checks the action sequence and final state
against TLC. Probes do not access real storage.
A standalone JSON build cannot establish agreement with the TLA+ policy.

The probe traces are bounded. Reuse Decide in a separate lifecycle
model for concurrency and crash recovery. Test event classification, resource
writes and source inclusion in the consuming app.

## Package development

From the app-modules root, set TLA2TOOLS_JAR and run yarn install --immutable
followed by yarn workspace @onekeyfe/tla-decision-codegen test. This checks
the committed example first, then exercises failure cases in temporary
directories.
