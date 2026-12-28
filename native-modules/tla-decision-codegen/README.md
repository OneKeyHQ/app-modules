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

## Review decisions offline

From this generator directory, run the following command after setup.

```sh
yarn inspect:policy examples/Delivery.tla --out build/policy
```

Open `build/policy/Delivery.html` to explore the full left-to-right layered
state graph. Pan, zoom, search, use the MiniMap, select a state or expand the
canvas. Parallel decisions share a non-overlapping orthogonal route, while
fallback bridges, recovery back-edges, local retry loops and hub terminations
use distinct line styles. Local retry satellites dock beside their host and can
be folded; coral corner dots condense edges to common terminal hubs and can be
toggled on. The graph combines different histories. Use the drill-down to follow
a particular branch with its real TLC history and recovery options.

Consumers can import the same Node API from their development scripts.
It returns the absolute filename and requires the same pinned TLC jar.

```js
import { generatePolicyReport } from '@onekeyfe/tla-decision-codegen/policy';

const file = generatePolicyReport('formal/Delivery.tla', { outDir: 'build/policy' });
```

The generator builds questions from reachable decisions, with one question
per state and input pair. It attaches a shortest fault-free prefix when
one exists and otherwise uses a recovery prefix. An explicitly ignored
command is reviewed at an idle boundary. Default waits remain in the
matrix. No extra file is read. Add optional standalone TLA+ comments such as
`\* @state Saving 保存回退决定`, `\* @action Verify 验证更新包` or
`\* @event WriteFailed 写入失败` for human review. Labels only affect display. Unknown identifiers remain visible as written. Consult
the source and host requirements to check business intent.

For the installed CLI, use these commands with a policy in your working directory.


```sh
tla-decisions inspect Delivery.tla --out review
tla-decisions verify Delivery.tla --out generated --report review --baseline old/Delivery.tla
```

Open `review/Delivery.html` locally. It embeds the policy source. Inspection
runs TLC. The verified badge requires successful compiled replay on the selected
targets. Use the command matrix to review states that can pause for input.
Select a cell to see an example path, sibling decisions and recovery actions.
The full matrix also includes queued outcomes and unreachable combinations.

For `INSTANCE DecisionGraph`, declare an intentional ignore in the corresponding
command record, e.g. `Cancel |-> <<"Forced","None">>` at `Forced`. This preserves
the sparse runtime table. An undeclared wait needs review. A self-loop with
an action is handled. With a same-named baseline, the diff highlights lost
rules even when the event disappeared or an explicit wait became implicit.
The report cannot infer requirements absent from both versions.

## Author and build

The consumer writes one file. Here is a complete `Fetch.tla` policy.

```tla
------------------------------ MODULE Fetch -----------------------------
Start == "Idle"
InitialStates == {Start}
Rules == {
  [at |-> Start, from |-> {}, on |-> [Begin |-> <<"Waiting","Read">>]],
  [at |-> "Waiting", from |-> {"Read"}, on |-> [
    Found |-> <<"Ready","None">>, Missing |-> <<"Failed","None">>]]
}
Recovery == <<>>
NoResult == {}
INSTANCE DecisionGraph
ValidDecision(s,e,r) == (s = "Waiting" /\ e = "Missing" => r[1] # "Ready")
==========================================================================
```

Each group says where an event is handled (`at`), which actions can
produce it (`from`) and what to do next (`on`). Each destination is a pair
of next state and action. Use `None` for no action, `from |-> {}` for an
external input and `NoResult` for actions that finish without a follow-up.
Only commands can be sent externally. Use different names for commands
and handler results. Each runtime rejects injected results before I/O.
The TypeScript `Command` union also checks this at compile time.
An empty `Recovery` blocks automatic replay of interrupted actions.
Write `ValidDecision` independently of the rules. TLC checks it for every
state and event, including ignored events that leave state unchanged.

The CLI supplies `DecisionGraph`, derives the domains, decision table and
per-action result types, then builds its own test inputs. No separate
result lists, test scenarios, model configuration or replay programs.
For example, Read can return Found or Missing. TypeScript enforces
`Promise<Event.Found | Event.Missing>`. Swift and Kotlin return
`FetchDecisions.ReadResult`. A no-result handler returns `null` in TS,
`Void` in Swift and `Unit` in Kotlin. Runtime checks also run before commit.

The rest of this guide uses [Delivery.tla](examples/Delivery.tla). Copy
only this file to `formal/Delivery.tla`. Its Full state accepts results
from two producers. DownloadFull can only report DownloadFinished while
CheckDownload can report BundleFound or BundleMissing. Using the state
alone would admit results from the wrong action. See the
[contract](docs/SPEC.md) for size limits and failure modes. Tables above 512 pairs omit
identity rows. TLC still checks every pair, up to 32768 pairs and 2048 active rows. This bound is independent of the per-command step limit.

**Upgrading the prototype** — regenerate JSON and all three targets
together and update handlers. Outcomes participate in the policy ID.
Finish old transactions with their original policy. The new code rejects
old checkpoints. Do not delete or reuse a live transaction key.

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

### Close the command matrix

Define `CommandBoundaries` after `INSTANCE DecisionGraph` in `Fetch.tla` to require complete
coverage on every `verify`, even without a report. Pin this requirement with
`verify ... --strict-commands` in CI so deleting the operator also fails.

```tla
CommandBoundaries ==
  RejectCommands({"Ready"}, {"Begin"})
  \cup SeparateCommand({"Failed"}, "Begin", Start, "Begin")
```

Group reviewed states and commands. The helpers describe an invalid input
or point to a fresh entry with an action. They never dispatch it. TLC derives
the other pairs from rules and checks reachable idle nonterminal states.
Use `inspect` to review gaps, then verify the edited policy.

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

Declare the safe restart mappings in `Recovery` in the policy.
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
runs the packaged Runtime model with your own outcomes and replays its
traces on the selected targets (Node, Swift and Kotlin/JVM by default). It covers all allowed seeds and
commands, normal execution, one interruption or cancellation, and restart.
It selects the protocol budget from the number of active transitions.
A second TLC model covers paths across commands and restart boundaries.
Read the StepLimit and RecoveryRequired
counts separately. Matching a limit or blocked recovery means the machine
behaved as modeled. It gives no guarantee of eventual business success.
For example, Delivery can keep downloading if a bundle is always missing.
Test real action outcomes and storage in the app. See [verification scope](docs/SPEC.md#conformance-and-acceptance).

## Choose the runtime owner

A JS-owned workflow keeps one policy in the app. Use the same target list
when generating and verifying. The TypeScript option requires tsc and Node,
with no Swift or Kotlin toolchain.

```sh
tla-decisions generate UpdatePolicy.tla --targets ts --out generated
tla-decisions verify UpdatePolicy.tla --targets ts --out generated --report review
```

Omit --targets for all three languages or select a subset such as swift,kotlin.
The JSON remains canonical. Unselected files are left alone. Remove obsolete
artifacts explicitly when moving an existing policy to a different owner.
The [bundle fallback model](../react-native-bundle-update/formal/BundleFallback.tla)
shows a small host-local contract. It has no UI or product rollout decisions.

Use `destination(state, event)` to inspect the resulting state without
dispatch or storage. In TypeScript, `actionFor(state, event)` returns the declared
action name or null for no action. Only a host with live evidence can authorize an action.

## Package development

Set TLA2TOOLS_JAR and run these commands from the app-modules root.

```sh
yarn install --immutable
yarn workspace @onekeyfe/tla-decision-codegen test
```

The suite checks committed outputs before testing changes in temporary
directories. It also replays [DeliveryRuntime](formal/DeliveryRuntime.tla)
fault schedules against the three machines. See [Runtime.tla](formal/Runtime.tla)
and the [model assumptions and coverage](docs/SPEC.md#runtime-model-and-trace-conformance)
before adapting it to another policy.
