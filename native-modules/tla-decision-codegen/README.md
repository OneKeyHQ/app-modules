# @onekeyfe/tla-decision-codegen

Turn a finite [TLA+ policy](examples/Delivery.tla) into a [canonical decision table](examples/generated/DeliveryDecisions.json).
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

Commit the policy and all four outputs. Exclude generated files from
formatters. Checkpoints store the original [JSON labels](docs/SPEC.md#platform-behavior-and-limits),
including names escaped in source code.

Include the generated Swift and Kotlin files in their targets and import the
TypeScript module. Kotlin uses generated.decisions by default. For a custom
namespace pass the same --kotlin-package to generation and CI.

## Select the initial state

Declare both the default and the complete set of safe entry points in TLA+.

```tla
Start == "Reconstruct"
InitialStates == {Start, "Verifying"}
```

Use `InitialStates == {Start}` when callers must always enter at Start.
The set must include Start and be a subset of States. In this example
Verifying is a phase, never evidence that a bundle passed verification.
Choosing a state alone does not dispatch an action.

| Target | Optional initial state |
| --- | --- |
| TypeScript | `new Machine(actions, { initialState: State.Verifying })` |
| Swift | `try Policy.Machine(actions: actions, initialState: .Verifying)` |
| Kotlin | `Policy.Machine(actions, initialState = Policy.State.Verifying)` |

Read `machine.state` after `resume()` to see restored progress. The seed
applies only to a fresh transaction. On Swift, use `await` to read state and
`try` when passing an explicit initial state or step limit.

## Run a policy

Register an Actions implementation once and send a new command with
`machine.send(event)`. Omit Storage for an in-memory machine. With Storage,
call `resume()` at startup before accepting new commands.

```ts
import { Machine, Event, type Actions, type Storage } from './generated/DeliveryDecisions';

const actions: Actions = {
  async onPersistFallback(step) {
    return (await target.saveFallback(step)) ? Event.Persisted : Event.WriteFailed;
  },
  async onCheckFallback(step) {
    return (await target.hasFallback(step)) ? Event.Persisted : Event.WriteFailed;
  },
  async onDownloadFull(step) {
    await target.download(step);
    return Event.DownloadFinished;
  },
  async onCheckDownload() {
    return (await target.hasCompleteBundle()) ? Event.BundleFound : Event.BundleMissing;
  },
  async onVerify() {
    await target.verify();
    return null;
  },
};

const storage: Storage = journal.forTransaction(target.id);
const machine = new Machine(actions, { storage });
await machine.resume(); // At startup, before accepting new commands.
// For a new input only
await machine.send(Event.BaseMissing);
```

Bind the functions to one transaction and immutable target. The example
assumes negative observations are conclusive. Throw on unknown evidence,
temporary read failure or an operation that may still be in flight.
Never infer signature validity from file presence or the checkpoint.

| Target | Construct with storage | Restore | New input |
| --- | --- | --- | --- |
| [TypeScript](examples/registration/demo.ts) | `new Machine(actions, { storage })` | `await machine.resume()` | `await machine.send(Event.BaseMissing)` |
| [Swift](examples/registration/main.swift) | `Policy.Machine(actions: actions, storage: storage)` | `try await machine.resume()` | `try await machine.send(.BaseMissing)` |
| [Kotlin](examples/registration/Demo.kt) | `Policy.Machine(actions, storage = storage)` | `machine.resume()` | `machine.send(Policy.Event.BaseMissing)` |

Run `yarn workspace @onekeyfe/tla-decision-codegen demo` in app-modules.
The examples simulate a completed download with a lost acknowledgement.
A new machine resumes, checks the bundle and enters Verifying with one
download. A failed fallback write stops with zero downloads. These examples
use in-memory storage and simulated I/O.

## One event loop for normal execution and restart

Declare `Resume(effect)` in the same TLA+ policy as `Decide(state,event)`.
This is a lookup for the first safe action after interruption. Every
subsequent event goes through the ordinary Decide table.

| Interrupted action | Resume selects | What happens |
| --- | --- | --- |
| PersistFallback | CheckFallback | Read the original step's receipt. Persisted or WriteFailed enters Saving. |
| DownloadFull | CheckDownload | Check the exact target. Full + BundleFound leads to verification. Full + BundleMissing requests a new download. |
| Verify | Verify | Repeat the same safe read with the original step number. |
| Any action with no safe entry | None | Raise RecoveryRequired and retain the intent. |

### Host responsibilities

- Bind one storage key and one owner to each transaction, including across
  processes and JS heaps. Use durable `load()` and atomic
  `compareAndSet(previous, next)`. Propagate failed reads.
- Deduplicate incoming commands and use the original step for idempotency
  or an atomic receipt. A restart check must be safe to repeat. Throw when
  evidence is uncertain. See [durable execution](docs/SPEC.md#optional-durable-execution).
- Bound I/O and call `machine.cancel()` when cancelling work. A durable
  commit may finish during cancellation. Resume before retrying. See
  [platform cancellation and step limits](docs/SPEC.md#machine-lifecycle-and-concurrency)
  for Swift tasks and Kotlin coroutines.

## Consumer CI

Run checks on the committed files before regenerating anything.

```sh
# Fast preflight with Node and Java
yarn tla-decisions check formal/Delivery.tla --out generated

# Full gate with all three compilers. Includes the preflight checks.
yarn tla-decisions verify formal/Delivery.tla --out generated
```

Both commands compare committed JSON and sources with TLC. Only `verify`
compiles and exercises the three targets. Test real action outcomes and
storage in the app. See [verification scope](docs/SPEC.md#conformance-and-acceptance).

## Package development

Set TLA2TOOLS_JAR and run these commands from the app-modules root.

```sh
yarn install --immutable
yarn workspace @onekeyfe/tla-decision-codegen test
yarn workspace @onekeyfe/tla-decision-codegen verify:runtime
```

The first suite checks committed outputs before testing changes in temporary
directories. The second replays [DeliveryRuntime](formal/DeliveryRuntime.tla)
fault schedules against the three machines. See [Runtime.tla](formal/Runtime.tla)
and the [model assumptions and coverage](docs/SPEC.md#runtime-model-and-trace-conformance)
before adapting it to another policy.
