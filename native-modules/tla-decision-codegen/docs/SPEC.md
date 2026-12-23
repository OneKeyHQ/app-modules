# TLA+ decision code generation contract

Status: implemented and tested on Node, host Swift and Kotlin/JVM. This build-time CLI turns finite, deterministic decisions
into versioned data, embedded lookup tables and a per-policy runtime. It implements no updater.
Consumers own policy correctness and host behavior.

## Ownership and scaffold exception

Created with yarn create:module. The native-modules template assumes a runtime
Nitro bridge. This CLI has no native runtime boundary. Omit the podspec,
native projects, Nitro spec, React, Bob, Babel, mobile TS configuration and
mobile build hooks. Keep workspace naming, license and release flow. Use tsc
and Node tests. Neither Java nor the generator ships in the consuming app.

## Public API and lifecycle

Run `tla-decisions <command> <input> --out <directory>`. The optional
`--kotlin-package` accepts lowercase package components and defaults to
`generated.decisions`. Use a PascalCase policy filename (1–64 ASCII letters
and digits). A policy named Delivery.tla yields DeliveryDecisions.json,
DeliveryDecisions.ts, DeliveryDecisions.swift and DeliveryDecisions.kt.

| Command | Input | Contract |
| --- | --- | --- |
| export | TLA+ | Evaluate and write canonical JSON only |
| build | Generated JSON | Validate the format and emit three sources without Java |
| generate | TLA+ | Run both steps in memory and write all four outputs |
| check | TLA+ | Re-evaluate, check JSON against TLC and compare all four files byte for byte |
| verify | TLA+ | Also compile and execute the checked sources against the original TLC results |

Only the three writing commands overwrite their named outputs. Failed evaluation or validation
must leave existing output files untouched. Writes are not transactional across files.
One writer per directory. Each invocation uses a private temporary directory
with cleanup on exit, one TLC worker and a 120-second subprocess timeout.
Local imports resolve relative to the policy. No cache, service or network
download. Use trusted inputs in unprivileged jobs. TLA2TOOLS_JAR must point
to the checksum-pinned TLC 1.7.4 jar for commands that evaluate TLA+.

## Data and identity

Export finite nonempty string sets States, Events, Effects, Start in States,
a total deterministic Decide(state,event) returning `<<nextState,effect>>` and
an independently authored ValidDecision(state,event,result) predicate. Keep
Print and PrintT out of the policy. Include no-op effects explicitly.
Identifiers are 1–64 ASCII letters, digits or underscores starting with a
letter. Support up to 512 state/event pairs and 512 effect names.

JSON v1 contains schemaVersion, start, sorted states, events, effects and
table[state][event] = { nextState, effect }. Every pair appears exactly once,
including unreachable pairs. Sorted keys, stable formatting, UTF-8 and LF
make artifacts reproducible. Reject unknown versions, malformed or incomplete
tables and out-of-domain results. A standalone build validates structure only.
CI must verify against TLA+ before accepting generated outputs.

## Platform behavior and limits

JSON v1 keeps the original symbolic names. Generated modules expose State,
Event and Effect enums. PascalCase labels are preserved. Prefix lowercase
initials and the Swift names Any, Self, Type and Protocol with an underscore.
Input labels must start with a letter, keeping this mapping injective.
Never persist enum numbers or ordinals across policy versions.

Each module exposes a typed start state and a pure decide(state,event) lookup
returning a Decision with typed nextState and effect. A miss yields null or
nil. The private table belongs to the runtime. No JSON, string-based dispatch
or policy interpreter is needed at runtime.

## External actions

The generated Actions interface (Swift protocol) requires one async method
named on<Effect>(step) per declared effect except the reserved no-op None. Register once by passing a conforming value to Machine. The low-level
execute function remains available for single steps. Missing methods
are compile errors for typed clients. Methods capture dependencies in an
instance or closure. Use one instance per transaction, with no global
registry. Swift implementations must be Sendable. Kotlin uses suspend methods.

## Machine lifecycle and concurrency

The npm package ships one runtime template per language. Code generation
embeds the matching implementation alongside the policy in one source file.
Create a Machine with actions for each transaction. It starts at Start, owns
one read-only observable state, and retains its handlers for its lifetime.
Instances have no global, cross-heap, process or disk synchronization. The
host must route a transaction to one owner. Do not persist enum ordinals.

Await send(event). The machine looks up a transition, awaits the selected
handler, commits the next state and feeds any returned Event into the next
iteration. None invokes no handler. A null or nil result ends this send and
returns the committed state. It does not imply installation success. Further
sends continue from that state. The host neither advances state nor pumps
events. JSON v1 declares the event domain, not per-effect result subsets.

- A busy instance rejects overlapping and reentrant sends with Busy. No queue,
  implicit retry or lock held while running user code. TypeScript owns the
  machine in one JS runtime. Swift uses actor isolation. Kotlin/JVM protects
  admission and commits with a monitor. The caller owns task scheduling.
- The default budget is 512 transitions per send. A positive maxSteps can
  override it. Exhaustion returns a StepLimit error before invoking another
  handler. A lookup miss raises InvalidInput. Handler errors propagate. The
  machine retains completed steps and releases admission on every exit.
- cancel() invalidates the current send. If a handler returns after cancellation,
  its transition is not committed and no follow-up event runs. The send reports
  Cancelled. Handlers that throw still propagate their error. Cancellation is
  cooperative. It cannot undo I/O, terminate a hung handler or unlock the
  machine before that handler settles. Hosts must bound I/O and reconcile
  external effects before retrying. A later send can reuse the instance.
- Without storage, a new instance starts at Start. The consumer owns external
  facts, error classification, cleanup and rejection of stale callbacks.

## Optional durable execution

Implemented for Node, Swift and Kotlin/JVM. Bind Storage to one immutable
transaction ID and target. Exactly one owner holds an exclusive lease across
load, handlers, reconciliation and writes. This includes UI/background JS
heaps and separate processes. The adapter owns locking and durable I/O.
load returns absence only for a fresh transaction. compareAndSet atomically
compares the entire prior Checkpoint (including absence) and durably replaces
it, returning false on conflict. Never delete, roll back or reuse a live key.
Surface read, decode and write errors. No implicit reset or migration.

- Each send and resume reloads one checkpoint. State before first load is Start.
  A checkpoint carries a versioned policy fingerprint, positive step number
  (up to 2147483647), symbolic state and event names (empty event ends a
  chain) and a pending flag. Reject incompatible or invalid records. The
  fingerprint identifies the generated policy, not the integrity of storage.
  Adapters must preserve every field and reject damage. Only trusted storage
  is supported. Never infer verification or activation rights from a journal.
- Before dispatch persist the pending state, input and step. Pass that step
  to the handler. None needs only the commit. Scope idempotency keys to transaction and step. Direct
  execute defaults to 0 and bypasses persistence. After the handler succeeds,
  commit state and follow-up event together, then publish state. A failed
  write or conflict stops the chain. A commit already in flight can succeed
  despite cancellation. Reload before deciding what happened.
- At startup call resume(). A completed chain returns its saved state.
  A committed follow-up continues automatically. A pending action requires
  an explicit reconciliation callback on resume, even if it may never have
  started. Return completed with its original result to skip dispatch or
  retry only when safe with the same step. Throw on uncertainty. Without
  reconciliation report RecoveryRequired. New sends cannot replace pending
  or queued work. A fresh send after completion is a new command. Callers
  must deduplicate external inputs. Each resume has its own step budget.
- No generic exactly-once guarantee for external I/O. Use an atomic business
  receipt or a target that deduplicates requests and retains their outcomes.
  A missing receipt alone need not prove absence. Cancellation, handler
  errors and process exit may leave pending work. Reconciliation must be
  safe to repeat. Production adapters, device crash tests, timeouts and
  migration between policy versions belong to consumers.

## Conformance and acceptance

A failed invocation exits nonzero. Check and verify never refresh outputs.
Verify compares the start value, every pair and the selected handler on Node, host
Swift and Kotlin/JVM. It also runs send from Start for every event, with
one follow-up event from the first handler. It compares action order and
final state with the TLC rows. Check the committed example before regenerating anything
in CI. Failure cases include invalid policies, malformed data, artifact drift
and a wrong effect in compilable code. Neither a deterministic expression nor
correct input classification follows from this finite check. Verify temporal
properties with a separate lifecycle model reusing Decide. Device packaging,
concurrency and interruption recovery require consumer tests.

## Implementation and evidence

- src/export.ts enumerates the input product and evaluates ValidDecision.
- src/table.ts checks the interchange format and compares decoded rows to TLC.
- src/render.ts embeds runtime templates, enums, tables and dispatchers. src/verify.ts and src/runner.ts
  compile and run independent probes. src/cli.ts owns outputs and cleanup.
- examples/Delivery.tla and examples/generated are the checked-in reference.
  test/cli.test.mjs covers the split build, invalid data, drift controls and
  missing handlers. examples/registration runs simulated success and write
  failure through Machine.send on each target. test/runtime.test.mjs and
  test/runtime exercise cancellation, overlap, step limits and reuse.
  Node child processes are killed before and after a checkpoint commit.
  Host Swift and Kotlin/JVM use injected commit failures and new instances.
  These tests cover neither device power loss nor production storage.
