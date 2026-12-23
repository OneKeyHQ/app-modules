# @onekeyfe/tla-decision-codegen

Turn a finite [TLA+ policy](examples/Delivery.tla) into a [versioned decision table](examples/generated/DeliveryDecisions.json).
The build embeds that table in [TypeScript](examples/generated/DeliveryDecisions.ts),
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

const step = Policy.decide(Policy.start, Event.BaseMissing);
if (!step) throw new Error();
const nextEvent = await Policy.execute(step.effect, actions);
```

The example assumes the storage adapter returns a boolean. After the write
completes, feed nextEvent back into decide with step.nextState. Do not treat
null or nil as success. It ends this turn of the loop. The example hands off
at download or verification and does not model their completion. The host
must handle thrown errors, cancellation and stale callbacks. Keep handlers
bound to the transaction that produced the effect. Never persist enum ordinals.

| Target | Bind the external functions | Call |
| --- | --- | --- |
| [TypeScript](examples/registration/demo.ts) | Provide an Actions object with async methods | `await Policy.execute(step.effect, actions)` |
| [Swift](examples/registration/main.swift) | Conform to Policy.Actions with Sendable closures | `try await Policy.execute(step.effect, using: actions)` |
| [Kotlin](examples/registration/Demo.kt) | Implement Policy.Actions with suspend methods | `Policy.execute(step.effect, actions)` |

Run `yarn workspace @onekeyfe/tla-decision-codegen demo` in app-modules.
Each demo injects a simulated storage result and a counting downloader.
Expect Full with one download for success and Stopped with zero for failure.
The generated dispatcher awaits one handler at a time. A host loop like
deliver in the examples decides when to send the next event. The reserved
None effect needs no handler.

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
a probe handler. The probe records its identity and returns a known enum
event. These checks cover dispatch and event forwarding, not real storage.
A standalone JSON build cannot establish agreement with the TLA+ policy.

The check covers one decision at a time. Reuse Decide in a separate lifecycle
model for concurrency and crash recovery. Test event classification, resource
writes and source inclusion in the consuming app.

## Package development

From the app-modules root, set TLA2TOOLS_JAR and run yarn install --immutable
followed by yarn workspace @onekeyfe/tla-decision-codegen test. This checks
the committed example first, then exercises failure cases in temporary
directories.
