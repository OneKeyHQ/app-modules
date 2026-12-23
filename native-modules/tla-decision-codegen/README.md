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

```ts
import { DeliveryDecisions } from './generated/DeliveryDecisions';
const result = DeliveryDecisions.decide(DeliveryDecisions.start, 'BaseMissing');
// { nextState: 'Saving', effect: 'PersistFallback' }
```

The host executes the effect and reports the observed event. Only a successful
write can produce Persisted. Treat null or nil as an unknown input and do not
dispatch effects. Review the example's no-op handling of unrelated events
before adopting it.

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
TLC vectors. It exercises the initial state, all pairs and unknown inputs.
A standalone JSON build cannot establish agreement with the TLA+ policy.

The check covers one decision at a time. Reuse Decide in a separate lifecycle
model for concurrency and crash recovery. Test event classification, resource
writes and source inclusion in the consuming app.

## Package development

From the app-modules root, set TLA2TOOLS_JAR and run yarn install --immutable
followed by yarn workspace @onekeyfe/tla-decision-codegen test. This checks
the committed example first, then exercises failure cases in temporary
directories.
