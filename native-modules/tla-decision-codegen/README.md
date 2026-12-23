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

The JSON records the start state, allowed initial states, three sorted domains, restart entries and the
complete state/event matrix. Each entry contains nextState and effect.
Checkpoints use the original JSON spelling. An enum member such as `_Type`
stores `Type`. A malformed record raises InvalidCheckpoint without changing
the machine, even if a new send would otherwise fail with RecoveryRequired. Preserve
the canonical bytes and exclude the generated directory from formatters.
Keep the TLA+ policy and all four artifacts under version control.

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

An invalid seed raises InvalidInput at construction, before storage access.
Omit both initialState and maxSteps for the nonthrowing Swift initializer.
Use `try Policy.Machine(actions: actions, maxSteps: 10)` for a custom budget.
All targets reject nonpositive limits before I/O. TypeScript requires a safe integer.
Read `machine.state` directly (await on Swift). With storage, read it after
`resume()` to see restored progress. A valid checkpoint takes priority over
the seed, including intermediate states outside InitialStates. A corrupt or
incompatible checkpoint fails closed. An empty store keeps the selected
seed until a transition is persisted.

## Run a policy

**TLA+ makes business decisions. Actions perform external operations.
The runtime owns execution.** The public application surface is Machine,
Actions, Storage and the State and Event enums. The generated module
keeps effect dispatch and lookup private.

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

The runtime persists intent before invoking an action. After success it
commits the next state and follow-up event together, then continues.
A different restart action must return an event. Throwing or returning null
from that check preserves the original pending record. The check itself
must be safe to repeat. Only map an action to itself if replay is safe.
Handlers receive the original step for checking receipts or deduplication.
A normal null or nil result ends a chain. A completed chain restores its
saved state without executing anything. A committed follow-up resumes
automatically. A fresh send cannot overwrite unfinished durable work.

- Without Storage, each machine starts at its selected state and keeps progress in memory.
  Read `machine.state` after resume. Swift uses an actor.
- One send or resume per instance. Overlap and re-entry fail with Busy.
  The default budget is 512 transitions per call. Exhaustion raises StepLimit.
  In TypeScript, set the limit with `new Machine(actions, { maxSteps: 10 })`.
  The budget resets on resume. Only storage preserves queued events across calls.
- Request cooperative cancellation with `machine.cancel()` during an active
  send or resume. Swift callers await cancel and handle both Machine.Failure.cancelled
  and native CancellationError. Kotlin hosts must signal the machine when
  requesting cancellation. Job.cancel() alone can leave non-suspending actions
  running and completion callbacks can arrive too late. Check ensureActive()
  in coroutine handlers around I/O. Bound I/O in the host. A commit in flight
  may finish after cancellation. Resume before issuing new work.
- Storage must provide durable `load()` and atomic
  `compareAndSet(previous,next)`. Return absence only for a fresh key.
  Reject damaged records and propagate I/O errors. Ensure exclusive
  transaction ownership across processes and JS heaps. Deduplicate external
  command delivery separately.
- External effects need atomic receipts or idempotency. The runtime cannot
  guarantee exactly-once I/O or schedule its own restart after process death.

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
TLC vectors. It checks admission or rejection for every state. It restores each state/event pair through the public machine
and checks pending dispatch, step identity, committed state and follow-up
event against TLC. It also sends every event from Start, allows the first handler
to produce a follow-up event and checks the action sequence and final state
against TLC. Probes do not access real storage.
A standalone JSON build cannot establish agreement with the TLA+ policy.

The probe traces are bounded. Reuse Decide in a separate lifecycle
model for concurrency and crash recovery. Test event classification, resource
writes and source inclusion in the consuming app.

## Runtime conformance in this package

[Runtime.tla](formal/Runtime.tla) models one command, durable dispatch,
cancellation, lost acknowledgements and restart. RejectBusy represents the
expected result. The replay probes exercise real re-entry during handlers.
[DeliveryRuntime.tla](formal/DeliveryRuntime.tla) instantiates it with
the same InitialStates, Events, Decide and Resume as the generated example.
It adds independent expectations for the fixture's outcomes and checks
event retention, intent before action, one logical write per target,
evidence before progress and eventual termination.

Run the CI gate after building and verifying the committed example.

```sh
yarn workspace @onekeyfe/tla-decision-codegen verify:runtime
```

TLC enumerates every allowed seed and input, with up to two interruptions
after intent, handler or commit. Six steps per call suffice for this fixture.
The model assumes the budget is sufficient and has no StepLimit exit.
Runtime tests exercise exhaustion separately. The probes
receive only the seed, command and interruption positions. They run the
compiled machines and compare observable loads (L), intents (I), handler
calls with reentrant Busy checks (A), commits (C) and completion (D) to
TLC. A lost acknowledgement (!) throws at the injection site. Cancellation
(~) calls the actual cancel method. Each restart uses a new machine and the
same simulated durable facts. Three negative model checks and an altered
TypeScript implementation test that the gate catches drift.

The model assumes one owner, atomic storage, trustworthy receipts, finite
I/O, weak fairness and a host that resumes interrupted work. This test
covers a bounded fixture. It cannot establish correctness of unmodeled
policies, device storage, OS scheduling or unbounded failures. Instantiate
Runtime with application outcomes and add matching probes for other policies.

## Package development

From the app-modules root, set TLA2TOOLS_JAR and run yarn install --immutable
followed by yarn workspace @onekeyfe/tla-decision-codegen test. This checks
the committed example first, then exercises failure cases in temporary
directories.
