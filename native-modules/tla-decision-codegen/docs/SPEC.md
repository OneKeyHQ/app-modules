# TLA+ decision code generation contract

Status: implemented and tested on Node, host Swift and Kotlin/JVM. This build-time CLI turns finite, deterministic decisions
into canonical JSON, embedded lookup tables and a per-policy runtime. It implements no updater.
Consumers own policy correctness and host behavior.

## Design principles and public surface

1. **All business decisions belong in TLA+.** Normal transitions, safe
   restart entry points, retries, fallback and stop conditions are policy.
2. **All external business operations belong in Actions.** A handler performs
   I/O or observes facts and returns a declared result. It never chooses a transition.
3. **All execution mechanics belong in the runtime.** It alone dispatches
   actions, advances state, persists intent and results, and resumes work.

The application uses Machine, Actions, Storage and the generated State
and Event enums plus generated per-action native result enums. Storage implements the runtime's checkpoint I/O. Checkpoint
records and errors are supporting data, not additional business interfaces.
Keep effect labels, tables, lookup and dispatch internal. No observer registry,
recovery callback, user-managed event pump or second recovery state machine.

## Ownership and scaffold exception

Created with yarn create:module. The native-modules template assumes a runtime
Nitro bridge. This CLI has no native runtime boundary. Omit the podspec,
native projects, Nitro spec, React, Bob, Babel, mobile TS configuration and
mobile build hooks. Keep workspace naming, license and release flow. Use tsc
and Node tests. Neither Java nor the generator ships in the consuming app.

## Public API and lifecycle

Run `tla-decisions <command> <input> --out <directory>`. The optional
`--kotlin-package` accepts lowercase package components and defaults to
`generated.decisions`. Reject the reserved roots `kotlin` and `java` before writing.
Use a PascalCase policy filename (1–64 ASCII letters
and digits). Reserve OneKeyDecisionExport, OneKeyReplay, OneKeyFlow, Runtime and DecisionGraph
for the generator. A policy named Delivery.tla yields DeliveryDecisions.json,
DeliveryDecisions.ts, DeliveryDecisions.swift and DeliveryDecisions.kt by default.

Build, generate, check and verify accept one optional `--targets` value,
a comma-separated subset of `ts,swift,kotlin`. Reject empty, repeated and
unknown targets, repeated flags, or use with export or inspect before
writing files. Always use the same canonical JSON and checkpoint identity
regardless of the subset or order. Leave unselected source files untouched
and do not load their runtime templates, inspect them for drift, or require
their compilers. The TypeScript target needs Node and tsc for replay.
Every verification still requires the pinned TLC toolchain, the policy's
Runtime fault schedules and lifecycle witnesses. Name the selected
generation targets in the CLI summary. Only after successful verification,
list all actual transition replay targets in the HTML badge, including the
temporary Swift and Kotlin runners requested by `--replay-native`. Owner
execution and finite fact replay remain TypeScript-only.

| Command | Input | Contract |
| --- | --- | --- |
| export | TLA+ | Evaluate and write canonical JSON only |
| build | Generated JSON | Validate the format and emit selected sources without Java |
| generate | TLA+ | Run both steps in memory and write JSON and selected sources |
| check | TLA+ | Re-evaluate, check JSON against TLC and compare selected sources byte for byte |
| verify | TLA+ | Also model this policy with Runtime.tla and replay TLC traces on each selected compiled machine |
| inspect | TLA+ | Evaluate the domain and lifecycle, then write a standalone HTML review |

Inspect defaults to the current directory. Its optional `--out` selects a
directory. Verify accepts `--report <directory>` to emit the same report
only after successful compiled replay. Neither report changes canonical
outputs. Both report modes support `--baseline <previous.tla>` with the same
module name, evaluated separately with its own local imports, and optional
`--host-map <host-map.json>` supplying deterministic AST host-handler locations
and side-effect metadata.

## Review evidence

The offline report contains the root policy source, evaluated decisions,
handler outcomes, recovery mappings, and examples from the TLC lifecycle.
Share only with readers authorized to see the source. A report cannot prove
product completeness or host behavior. Inspection alone never claims
compiled replay. The page makes no network requests and stores no input.
Only static template fragments may be parsed as HTML. Insert model values,
policy source and filter text using DOM nodes or fixed attributes.
A standalone TLA+ comment of the form \* @state Name Label supplies a
display label for this report. Support @event and @action the same way.
Use identifiers when labels are absent. Never infer labels from a module name.
Keep the runtime table and checkpoint identity independent of review evidence.

- Use actual TLC rule membership for root policies with a standalone
  `INSTANCE DecisionGraph`. A declared identity with None is an explicit
  wait. For a command this records intentional ignore. Same-state actions
  are handled. Predicate-only policies have no declaration evidence.
- At reachable nonterminal command boundaries, flag every unclassified identity
  as undecided. Separate queued results, terminal states and inputs with
  no reachable context. Exclude these from the default command count.
  A missing matrix cell alone cannot prove a requirement.
- Compare the union of old and new domains. Highlight disappearing
  decisions and lost explicit waits even if the sparse JSON did not change.
  Show changes to allowed starts, action results and recovery separately.
  Source hits are navigation hints only. A path is one reachable example.
- Provide a rule view linked from the map, branch walk and matrix. Distinguish
  current state, external command or queued result, dispatched action and
  state committed on success. Show the evaluated Decide tuple. For each
  allowed result, resolve the next decision in the committed state and
  allow following it. Distinguish no action, no result, interrupted recovery,
  terminal states and default waits. Omit terminal commands from the rule
  trigger list and identify them as terminal when opened directly. A recovery link retains the original Decide tuple and
  shows the selected Resume handler and its results in the rule chain,
  including after following a result and going back. Explain interruptions
  per caller. An interrupted inspection repeats under the original pending
  action, even when that inspection has no independent retry permission.
  Separate contract choices from observed TLC paths.
  Do not infer host predicates or require additional author annotations.
- Reports are named `<Module>.html`. The CLI prints the path and counts.
  Check and verify never overwrite the generated decision artifacts.

The Node subpath `@onekeyfe/tla-decision-codegen/policy` exports
`generatePolicyReport(input, {outDir, baseline, hostMap})`. It accepts a policy path
and optional paths for the output directory, comparison file and host AST map object. It runs
the same inspection as `tla-decisions inspect` and returns an absolute
HTML path. The local `yarn inspect:policy` script builds and runs this CLI.
All three require the pinned TLC jar and Java.

Open the report on a branch diagram. Label the incoming connections with
the source state and triggering command or queued result. Fan each action
out into one visible, non-overlapping lane per allowed return value, with
the decision taken in the committed state. Preserve all results, including
stops, retries and rejections. Do not guess success from terminal status.
Keep separate recovery checks distinct and mark contract results absent
from the relevant TLC edges. Include commands that dispatch no action.
Use only evaluated policy data and optional display labels.

Also build a navigable left-to-right layered overview of the complete policy from
TLC decisions and lifecycle nodes, computed at build/inspect time using
Dagre (`@dagrejs/dagre`) plus generic topological structuring and
obstacle-avoiding orthogonal channel routing (no hardcoded policy topology,
coordinates or companion layout files). Group parallel transitions, mark
self-loops, dock pure two-cycle local retry/wait satellites beside their host
state, classify cross-branch fallback bridges, return/recovery cycles and
high-fan-in hub terminals solely from graph structure, and distinguish
terminal, waiting, processing and unreachable states. Route visible edges on
non-overlapping tracks with spaced ports so connectors avoid crossing nodes
and colliding on shared segments. The standalone offline HTML embeds the
precomputed layout with no external scripts, fonts or CDN requests, and
supports zoom, pan, fit, fullscreen, search, MiniMap, semantic zoom,
progressive disclosure (such as folding local satellites or toggling hub
termination lines), and focused upstream/downstream inspection. Fold only
single-host satellites without another incoming state or initial entry.
Resolve state names against the layout's own entries. Fan-in alone never
indicates failure. Map links center the selected state in the visible
viewport. MiniMap clicks and drags use the rendered SVG transformation
and stay within the graph bounds. The overview
labels each state card and marks grouped transitions with the distinct
actions they dispatch. Include same-state actions, omit None from action
counts, and expose all triggers on a selected edge, including any branches
without an action. The map projects away monitor history. Selecting a branch must use a real history,
preserving queued results and recovery choices. Generate one review question
per reachable handled or explicitly waiting state and event pair. Identity
commands are inspected at an idle boundary without inventing TLC edges.
A removed decision may be reported with a baseline. A never-declared
requirement cannot be inferred. Labels are presentation only. No companion
file, manual scenarios or predefined question list is required.

In the Studio, guided branch choices follow the outgoing TLC edges for the
actual monitor node, event and normal or recovery dispatch. For grouped
edges, the scenario selector opens each trigger with its own TLC history.
Every guided entry point includes the next prompt when a successor exists
and is not terminal. The selected step remains focused.
Focusing an action selects a reachable dispatch, preferring a normal call
over recovery. If no caller is reachable, clear the prior simulation and
show that the action is unreachable.
Opening a terminal node selects no command and offers no further steps.
Baseline changes for terminal commands and removed cells remain available
as read-only comparisons of the previous and current behavior.
Folded counter families retain every reachable non-plumbing exit in the
stage. Expanded edges use the original state names. Expose same-state
actions on their node.
Rule names and state names are own keys, including names such as constructor.
Minimized clauses must agree with the raw table for every supported axis
width. Selectors reflect the displayed scenario, rule, filter and action
after each redraw.

## Closed command boundaries

A DecisionGraph policy may define a top-level `CommandBoundaries == ...`.
This opts every verify invocation into exhaustive command classification,
including verification without HTML. Pass `--strict-commands` to verify to
require it even if the declaration is removed. Other policies retain open
review cells by default. Inspect must still show missing classifications.

TLC derives handled inputs and explicit waits from Rules. Supply only
additional evidence for otherwise implicit identities. Union the sets from
`RejectCommands(states, commands)` and
`SeparateCommand(states, command, seed, entryCommand)`. Reject conflicting
classifications, invalid names, overlap with any declared rule and targets
without an action at an allowed initial state. A separate entry names where a
fresh, authorized operation may start. Neither annotation forwards a command,
modifies Decide or changes generated code, runtime behavior or checkpoint IDs.

At each reachable nonterminal state with no queued outcome, verify must fail
on an uncovered external command and name the pair. Exclude internal results,
terminal states and states without an idle boundary. Reject stale annotations
outside that scope in strict verification. HTML distinguishes explicit waits,
rejections, separate entries (with their destination) and unconfirmed inputs.
Changes to classification and entry targets must be reviewable with a baseline.

Scan the entire root module for command boundaries, MachineRules and lifecycle
monitors. Ignore declarations in nested modules, strings, line comments and
nested block comments. Resume scanning after each nested module ends.
The two boundary kinds have distinct tags, even when an entry is malformed.
Both destination names are required for an independent
entry. Names such as Event and constructor must work across generation,
sparse lookup and compiled probes. Lifecycle replay applies the 512 step
budget per send or resume and explicitly resumes the remaining witness.
Finite rules may use compact projections in TS. Their values, input checks,
exhaustive dispatch and canonical policy identity are unchanged.

## Output limits

Only export, build and generate overwrite their named policy outputs. Failed evaluation or validation
must leave existing output files untouched. Writes are not transactional across files.
One writer per directory. Each invocation uses a private temporary directory
with cleanup on exit, one TLC worker and a 120-second subprocess timeout and 16 MiB per captured output stream.
Each TLC graph or replay file is also capped at 16 MiB. Compiled probes
run in batches targeting 3 MiB of expected output each. Excessive branching can exceed these limits. Reduce the modeled domain
if verification reports resource exhaustion.
Local imports resolve relative to the policy. No cache, service or network
download. Use trusted inputs in unprivileged jobs. TLA2TOOLS_JAR must point
to the checksum-pinned TLC 1.7.4 jar for commands that evaluate TLA+.

## Authoring and outcomes

A single policy can INSTANCE the packaged DecisionGraph. Declare Start,
InitialStates, Rules, Recovery, NoResult and an independent ValidDecision.
Each rule groups one state (at), a set of result producers (from, empty for
external input) and event keys (on) mapping to <<next state, effect>>.
State and event determine the same decision regardless of producer.
Unmatched events preserve state without an effect. Only events outside the union of all handler results are commands.
Reject mixed command/result labels in graphs and policies with no command.
On all targets send rejects internal results with InvalidInput before I/O
(after the Busy guard). Trusted queued results remain resumable.
The graph derives States, Events, Commands, Effects, Decide, Resume and Outcomes.
Generated TypeScript must compile with class field transforms even when the
consumer has no private method transform. Keep the mutable runtime and its
internal entry points private. Use private arrow fields for internal helpers.
TypeScript exports Command as an Event subset for send, plus Checkpoint
for storage adapters. Native send retains its Event parameter. Callers
must stop injecting results directly and use durable resume for queued work.
State names come from the graph. Reject unknown seeds, conflicting edges,
unknown producers, mismatched destination states, ambiguous results or
unaccounted handlers. A missing Recovery key blocks automatic restart.
Use `Recovery == <<>>` for no restart routes. Never infer retry permission.
A handler with no event must be in NoResult. None implicitly has no event.

Explicit operator policies must supply Outcomes(a), a nonempty subset of
Events or {""} alone. Use {""} for None. Separate recovery inspections
must produce an event. Regenerate all artifacts together. The old prototype
JSON and checkpoints lack this contract and are rejected. No migration.
Action methods return a TypeScript union of Event members or null alone,
and native per-action result enums or Void/Unit. Swift and Kotlin convert
results to Event internally. Check the actual dispatched action (including
a recovery check) after cancellation checks and before committing a result
or publishing state. Reject invalid results including undefined with
InvalidInput. A missing separate recovery result retains RecoveryRequired.
A prior intent is retained on failure.

## Production binding checks

For TS use instrument with a checked JSON table and a fresh output directory
to build a Node test copy. Compile with Node typings for CommonJS or ESM.
The recorder writes symbolic steps and trace metadata to bindings.jsonl.
Rejected action results in Machine, a phase, a recovery probe or a durable
reply leave a failure marker without the rejected payload. Verification
must fail even when the host catches the error and other calls cover every
declared result. Pass the file to verify --bindings.
Verify every observed transition against the independently evaluated policy.
Reject unobserved external commands, invalid entries and incorrect results.
The report distinguishes observed outcomes from declared but unobserved ones.
A binding baseline (--binding-baseline) requires every previously observed
entry and blocks any additional uncovered result. Check the constructor seed
once per instance, and chain every subsequent send to its prior destination.
Use fresh in-memory instances for these traces. Durable faults and resume
are verified separately by TLC replay.
Exercise shipping adapters with mocked I/O separately from generated probes.
Never ship the test copy. No recorder is added to the shipping runtime.

In TS, a host may bind one external command at an observed idle state
and handle its actions until the next idle boundary. Validate the action
return before dispatching a successor, including null for no-result actions.
An absent binding, wrong command, invalid outcome or step overflow fails
closed. This operation owns no storage and cannot resume a pending intent.
Keep independent checks of the actual host bindings alongside synthetic
TLC replay. Encode each rule name and field name separately before parsing
the fact stream. Reject malformed names even in computed domains.

## Data and identity

Export finite nonempty string sets States, Events, Effects, Start in States,
a total deterministic Decide(state,event) returning `<<nextState,effect>>` and
an independently authored ValidDecision(state,event,result) predicate. Keep
Print and PrintT out of the policy. Explicit policies include no-op effects when used.
Identifiers are 1–64 ASCII letters, digits or underscores starting with a
letter. Support at most 512 states, events and effects each, 32768 pairs and
2048 transitions other than the implicit identity with None. This limit
bounds the number of distinct branches independently of the 512-step
default per command. Kotlin outcome dispatch must fit a JVM method even
for dense outcome sets. Check membership against the declared event domain
independently of the handler result conversion.
Wide policies still use the existing step budget.

Declare a total Resume(effect) mapping every effect to an ordinary action
from Effects or the reserved None (blocked). None must map to None. A
different action is a repeatable fact check. Mapping to itself explicitly
authorizes same-step replay of a read or an idempotent operation. Missing
mappings fail generation. Never infer replay safety from an action name.

Every policy must declare a nonempty InitialStates subset of States containing
Start. Use {Start} when only the default is safe. The allowlist applies to
fresh instances, never to the set of states reachable by transitions.

The JSON contains start, sorted initialStates, states, events, effects,
optional rules, resume[effect], sorted outcomes[effect] (empty array for no event) and table[state][event] = { nextState, effect }. For products above 512 omit identity transitions with None in JSON
and generated tables. A missing entry within this sparse domain means identity
with None. Validate every pair with TLC including unreachable pairs. Sorted keys, stable formatting, UTF-8 and LF
make artifacts reproducible. Normalize template line endings before embedding.
Reject extra fields, malformed or incomplete tables and out-of-domain results. A standalone build validates structure only.
Generate and export construct the table directly from the validated TLC rows.
Bind the state and effect domains once before enumerating the input product.
For each pair, validate and emit the same evaluated decision. Keep both
domain membership and the consumer's ValidDecision check in TLC.
Build, check and verify independently decode incoming JSON and require a
canonical byte match. Check and verify also compare decoded rows with TLC.

## Platform behavior and limits

JSON keeps the original symbolic names. Generated modules expose State
and Event enums. Effect is private. PascalCase labels are preserved. Prefix lowercase
initials and the Swift names Any, Self, Type, Protocol, RawValue and AllCases with an underscore.
Input labels must start with a letter, keeping this mapping injective.
Checkpoint state and event strings use the original JSON names. Escaping
applies only to source identifiers. For example, member _Type persists as
Type. Reject escaped aliases on load. The unpublished prototype's escaped
records have no migration path. The empty event still ends the chain.

Each module owns a private start state and a pure decide(state,event) lookup
returning a Decision with typed nextState and effect. In the sparse format an omitted
pair within the domain leaves state unchanged. An invalid input yields null or nil. The private table belongs to the runtime. No JSON, string-based dispatch
or policy interpreter is needed at runtime.

## External actions

The generated Actions interface (Swift protocol) requires one async method
named on<Effect>(step) per declared effect except the reserved no-op None.
Register once by passing a conforming value to Machine. Missing methods
are compile errors for typed clients. Methods capture dependencies in an
instance or closure. Use one instance per transaction, with no global
registry. Swift implementations must be Sendable. Kotlin uses suspend methods.
Policies with only None must compile with TypeScript `noUnusedParameters` enabled.

### TypeScript command-scoped actions

TypeScript also exposes `CommandActions<C>` and
`runCommand(command, actions, mapError?)` for a single in-memory send from
Start. Compute the required handlers from the command and the transitive
closure of every declared result in its committed state. Stop at waits,
no-result actions and already visited pairs. Include cycles, omit unrelated
commands and durable-only recovery handlers. A union of commands requires
the union of their handlers. Validate and capture every required method
before dispatch. Reject missing methods and invalid commands with InvalidInput.
Invoke methods with their original receiver. Each call owns a fresh Machine
with its normal step budget, no storage, no seed override and no follow-up
send or resume handle. Use Machine for multi-command or durable ownership.

An optional synchronous mapError(error, methodName) translates a host throw
or rejected promise to a result common to the reachable handlers. Without a
mapper the error propagates. Never translate invalid handler results,
configuration errors or runtime failures. Validate mapped results with the
same action-specific runtime check. The Swift and Kotlin API, canonical
table and checkpoint identity are unchanged. The checked Delivery fixture
covers command-scoped execution, startup validation and invalid outcomes.

### TypeScript snapshot entry

`runFromSnapshot(state, command, actions, mapError?)` runs one fresh send
from a trusted host snapshot. Generate `SnapshotActions<S,C>` only for
InitialStates and commands whose first decision changes state or dispatches
an effect there. Reject an identity wait, a result event or any other seed
before handler I/O. Infer the required actions from that pair. Apply the
same preflight and result validation as runCommand, including mapped errors.
Each action must return only the outcomes of the actual dispatched handler.
Use distinct actions in Rules for narrower contexts such as a full-only
download. Possible is a lifecycle assumption, never a runtime permission.
The host must verify the snapshot's target, attempt and receipt under its
own lock. Never use user-provided state, pending intents or queued results
as snapshots. Use durable resume for journaled work. No new checkpoint,
canonical JSON, Swift or Kotlin API is introduced.

### Typed command exits and child commands (TypeScript)

The one-shot APIs accept only seeds and commands that dispatch an action or
change state. Machine.send retains the general wait semantics. Infer the
finite union of reachable exits for each entry, including implicit waits in
sparse tables. Every exit pairs the committed state with the event consumed
by the last transition, including transitions that invoke a no-result action.
A cycle alone contributes no exit. Preserve the state-only return convention
of runCommand and runFromSnapshot with narrower return types. Expose the
pair through runCommandResult and runSnapshotResult. Both use the same
validated execution as the state-only API. Mapped errors must belong to the
outcome set common to every reachable handler across the selected entry or
union. Never pass MachineError to a host error mapper.

subcommand(command, actions, routes, mapError?) binds a child to a parent
action. Capture handlers and an exhaustive mapping from child exit events
to parent outcomes before I/O. Each invocation gets a fresh in-memory child
with its own step budget. Validate route values as policy results at binding
and enforce the parent action's Outcomes before its commit. No implicit
retry, durable child journal, cross-heap state or native target is added.
Use finite composition, with separate policy transitions and tests for
every parent/child result mapping. TLC explores each command independently.
Host integration tests replay the wiring between commands.

## Machine lifecycle and concurrency

The npm package ships one runtime template per language. Code generation
embeds the matching implementation alongside the policy in one source file.
Create a Machine with actions for each transaction. The optional initialState
selects an allowed state, defaulting to Start. Construction rejects forbidden
values with InvalidInput before I/O. Swift construction with an explicit
initialState or maxSteps throws. The default initializer with actions and
optional storage stays nonthrowing.
In TypeScript, omitting storage selects in-memory execution. JavaScript
callers passing undefined get the same default. Any other value must provide
callable load and compareAndSet methods. Reject invalid adapters with
InvalidInput at construction, before I/O or dispatch. Generated TypeScript
must compile with strict, exactOptionalPropertyTypes and noUncheckedIndexedAccess
enabled. The machine
exposes its seed as read-only state until the first load. A valid checkpoint
always overrides a valid seed, even if its committed state is outside
InitialStates. Never use a seed to replace pending work or recover from a
damaged record. Construction alone does not persist a seed. The policy
fingerprint covers the allowlist. The machine retains its handlers for its lifetime.
Instances have no global, cross-heap, process or disk synchronization. The
host must route a transaction to one owner. Do not persist enum ordinals.

Await send(event). The machine looks up a transition, awaits the selected
handler, commits the next state and feeds any returned Event into the next
iteration. None invokes no handler. A null or nil result ends this send and
returns the committed state. It does not imply installation success. Further
sends continue from that state. The host neither advances state nor pumps
events. Only a no-result handler can end a chain directly.

- A busy instance rejects overlapping and reentrant sends with Busy. No queue,
  implicit retry or lock held while running user code. TypeScript owns the
  machine in one JS runtime. Swift uses actor isolation. Kotlin/JVM protects
  admission and commits with a monitor. The caller owns task scheduling.
- The default budget is 512 transitions per send or resume. Construction
  rejects nonpositive maxSteps with InvalidInput. TypeScript also rejects
  values outside the safe integer domain. Exhaustion raises StepLimit
  before invoking another handler. A lookup miss raises InvalidInput. Handler errors propagate. The
  machine retains completed steps and releases admission on every exit.
- cancel() requests cancellation of the current send or resume.
  Idle cancellation has no effect. If a handler returns after cancellation,
  its transition is not committed and no follow-up event runs. The send reports
  Cancelled. For in-memory execution the final state commit completes the send.
  A later cancellation cannot change that success into an error. Cancellation
  between steps keeps the completed state and stops the next dispatch.
  Handlers that throw still propagate their error. Cancellation is
  cooperative. It cannot undo I/O, terminate a hung handler or unlock the
  machine before that handler settles. Hosts must bound I/O and reconcile
  external effects before retrying. A later send can reuse the instance.
- Without storage, a new instance starts at its selected seed. The consumer owns external
  facts, error classification, cleanup and rejection of stale callbacks.
  A committed internal result stays queued on this instance across StepLimit,
  cancellation or failure of the next handler. New commands fail with
  RecoveryRequired until explicit resume drains it. Reconcile external effects
  before resuming a failed handler. Only durable mode survives instance loss
  and uses Resume mappings for pending writes.

| Target | Explicit machine cancellation | Host cancellation |
| --- | --- | --- |
| TypeScript | machine.cancel() sets the active call's flag | The host must forward cancellation and interrupt I/O separately. |
| Swift | await machine.cancel() requests Failure.cancelled | Task cancellation can independently throw CancellationError. Handle both errors. |
| Kotlin/JVM | machine.cancel() sets the flag under the monitor | No kotlinx.coroutines dependency. Job.cancel() alone may allow non-suspending actions to continue. |

Signal machine.cancel() when requesting cancellation. Waiting for Job
completion may be too late. Kotlin hosts using kotlinx.coroutines should
also check ensureActive() in handlers around I/O and before returning.
Hosts schedule blocking operations off the UI thread. A durable transition
needs at most one intent write, one action and one commit, with no parallel
dispatch within a machine.

## Optional durable execution

Implemented for Node, Swift and Kotlin/JVM. Bind Storage to one immutable
transaction ID and target. Exactly one owner holds an exclusive lease across
load, handlers, recovery and writes. This includes UI/background JS
heaps and separate processes. The adapter owns locking and durable I/O.
load returns absence only for a fresh transaction. compareAndSet atomically
compares the entire prior Checkpoint (including absence) and durably replaces
it, returning false on conflict. Never delete, roll back or reuse a live key.
Surface read, decode and write errors. Never reset on a read error.

- Each send and resume reloads one checkpoint. State before first load is the seed.
  A checkpoint carries a policy fingerprint, positive step number
  (up to 2147483647), symbolic state and event names (empty event ends a
  chain) and a pending flag. Reject incompatible or invalid records.
  State and event names must match their ASCII spelling exactly on all targets.
  Only null (nil on Swift) means absence. An undefined or non-object
  TypeScript result is invalid. Pending requires an event whose original
  decision selects an action, even when its restart mapping is None.
  Both entry points reject bad data with InvalidCheckpoint before changing
  state or step. Valid pending or queued progress is published before a
  new send fails with RecoveryRequired. An instance with known committed
  progress rejects later absence. At step 2147483647 a pending action may
  still resume at that step, but allocating another step raises StepLimit.
  The fingerprint identifies the generated policy, not the integrity of storage.
  Adapters must preserve every field and reject damage. Only trusted storage
  is supported. Never infer verification or activation rights from a journal.
- Before dispatch persist the pending state, input and step. Pass that step
  to the handler. None needs only the commit. Scope idempotency keys to
  transaction and step. After the handler succeeds,
  commit state and follow-up event together, then publish state. A failed
  write or conflict stops the chain. A commit already in flight can succeed
  despite cancellation. Reload before deciding what happened.
- At startup call resume(). A completed chain returns its saved state.
  A committed follow-up continues automatically. For a pending action,
  resume() looks up Resume on its original effect and invokes the selected
  ordinary handler with the original step. None raises RecoveryRequired.
  A separate check must return an event. If evidence is unavailable, throw.
  On error, null inspection, cancellation before commit or another crash,
  preserve the original intent. A check must be safe to repeat. Its event
  joins the same next state and Decide loop as the original action's result.
  Model this state as awaiting the outcome. A check alone cannot establish
  that the interrupted action succeeded. An explicit same-action replay
  keeps the original result contract.
- New sends cannot replace pending or queued work. A fresh send after
  completion is a new command. Callers deduplicate external inputs. Each
  resume has its own step budget. The fingerprint binds a checkpoint to
  the policy name and complete canonical table, including restart mappings and outcome sets.
- No generic exactly-once guarantee for external I/O. Use an atomic business
  receipt or a target that deduplicates requests and retains their outcomes.
  A missing receipt alone need not prove absence. Cancellation, handler
  errors and process exit may leave pending work. Production adapters,
  device crash tests and timeouts belong to consumers.

## Runtime model and trace conformance

Runtime.tla models a single command with one durable owner, dispatch,
intent, action, atomic commit of state and event, cancellation, interruption
and resume. DeliveryRuntime.tla instantiates the model with the checked Delivery policy,
every allowed seed and input, at most two interruptions and six steps per
call. The fixture assumes enough budget to finish each call. The model distinguishes StepLimit and blocked recovery from completion. Each action trace records the expected Busy result.
The three replay programs attempt an actual nested send. TLC does not prove
mutual exclusion. These checks do not cover arbitrary consumer policies.
Check allowed entry, intent before dispatch, no duplicate
business writes, retained follow-ups, evidence before progress and eventual
completion under weak fairness, bounded faults and eventual host restart.
Safe reads can run repeatedly. The initial command remains available until
the first durable write. Adapters supply trusted receipts and exclusive
ownership. Unlimited failure and indefinitely hung I/O are outside the model.

The package’s Delivery regression suite must extract complete traces from TLC, replay the fault schedules on the
three checked-in generated machines, and compare observed action, step,
checkpoint, restart and terminal behavior. Require nonempty coverage of
normal execution, interruption, cancellation and repeated interruption.
For each reachable intent, action and commit with fault budget remaining,
cover continuation, interruption and cancellation at that point.
Give each replay only the seed, command and fault schedule. Compare loads
(L), intents (I), handler calls (A), commits (C) and completion (D).
A lost acknowledgement (!) throws at the cut. Cancellation (~) calls cancel().
Each restart uses a new machine and the same simulated durable facts.
Include negative controls for model and implementation drift. This is bounded
trace conformance. It supplies no universal source-level refinement proof.

## Conformance and acceptance

A failed invocation exits nonzero. Check and verify never refresh outputs.
Verify tests every state for initial admission against TLC and compares the start value, each normal transition and each reachable
kind of pending dispatch for each declared result through Machine on each selected target (Node, host Swift or Kotlin/JVM).
It also instantiates the packaged Runtime with the actual policy, all
initial states and commands, nondeterministic handler results, up to one
interruption or cancellation, and bounded protocol windows. Use the number
of non-identity decisions plus one for the final no-op, clamped to 6–512
steps per invocation. Longer chains must repeat a row or exhaust the
default runtime budget. Merge equivalent
protocol states independently of log history while distinguishing post-action
faults from write-boundary faults. Separately explore reachable
commands and action results across calls, including recovery inspections.
Build witnesses automatically from the finite graph. Compare repeated sends
on the same machine and durable restarts, including edges past the protocol
window. An optional single-file lifecycle monitor checks history-dependent
safety and progress. Reject violations in verify. Compare action
order, step IDs, checkpoint writes, loads and final states on each selected platform.
Replay uninterrupted schedules in memory too. Report exhausted budgets
and blocked recovery separately. Neither is successful business completion.
The model checks eventual return or explicit stop under weak fairness.
It assumes atomic I/O and a single owner. It does not infer business
liveness, receipt semantics or unbounded termination. Fail verification on
model, compiler, replay or resource errors. No separate consumer harness. Check the committed example before regenerating anything
in CI. Failure cases include invalid policies, malformed data, artifact drift
and a wrong effect in compilable code. Neither a deterministic expression nor
correct input classification follows from this finite check. Device packaging,
concurrency and interruption recovery require consumer tests.

## Lifecycle monitor

OneKeyFlow explores every non-identity command from quiescent states and
every queued decision, including outcomes of alternate Resume handlers.
The policy may opt into history checks by declaring InitialFacts at the
start of a line in the root module. Reserve InitialFacts and AdvanceFacts
for this purpose. The verifier requires all four operators together.

- InitialFacts is a finite monitor value. Use records of booleans and
  identifiers. TLC's string representation identifies facts during replay.
- Possible(facts, action, outcome) describes environment assumptions such
  as a stable transaction mode. At least one result must remain for each
  enabled dispatch. Row tests and Runtime still exercise unfiltered results.
- AdvanceFacts(facts, state, event, action, outcome) asserts independent
  safety properties and returns the next facts. The action is the invoked
  handler. Decide(state,event)[2] gives the original operation.
- Terminal(state) identifies absorbing states. TLC rejects queued work or
  activity at those states. Under weak fairness, queued work must eventually
  yield to the host. A changing bit distinguishes a busy self-loop from
  stuttering. Reverse reachability additionally requires a fault-free path
  to some terminal from every reachable node. The host can still withhold
  a command indefinitely. No guarantee of eventual installation.

The verifier reconstructs paths using breadth-first search over TLC edges,
one route per edge and reachable terminal class, reusing paths covering
multiple edges. Include at least one traversal of a retry cycle when
covering its closing edge. Use a new durable instance at each command or
interrupted intent and the same instance for consecutive in-memory commands.
The host supplies outcomes and fault timing. Compare loads, intents, actions,
step numbers, commits and returns. Policies without a monitor stop these
paths at the next command boundary. Report edges with no finite suffix and
retain row tests and bounded protocol probes for unconditional loops.
Monitor operators do not affect generated code or checkpoint identity.

## Implementation and evidence

- formal/Runtime.tla and formal/DeliveryRuntime.tla define the protocol
  and fixture. formal/runtime.test.mjs runs TLC and compares the three
  compiled probes with its traces. It checks negative controls for dropped
  events, unsafe replay and a lost wake-up.
- src/export.ts enumerates the input product, evaluates ValidDecision and
  runs formal/OneKeyReplay.tla and formal/OneKeyFlow.tla. src/flow.ts
  reconstructs lifecycle witnesses. formal/DecisionGraph.tla derives the operators.
- src/table.ts checks the interchange format and compares decoded rows to TLC.
- src/render.ts embeds runtime templates, enums, tables and dispatchers. src/verify.ts and src/runner.ts
  compile and run independent probes. src/cli.ts owns outputs and cleanup.
- examples/Delivery.tla and examples/generated are the checked-in reference.
  test/cli.test.mjs covers the split build, invalid data, drift controls and
  missing handlers. examples/registration runs a lost download acknowledgement
  and a failed fallback write through send and resume on each target.
  The demo rebuilds the runner from source in a checkout, even when a previous
  build exists. Installed packages use the precompiled runner.
  test/runtime.test.mjs and test/runtime exercise cancellation, overlap,
  step limits and reuse.
  Shared malformed records exercise send and resume before publication.
  All three hosts check intent and commit conflicts, cancellation on load,
  missing storage after progress, step exhaustion and a second command.
  The CLI probes compare persisted labels against the unescaped TLC rows.
  Node child processes are killed before and after a checkpoint commit and
  while checking evidence on restart.
  Host Swift and Kotlin/JVM use injected commit failures and new instances.
  These tests cover neither device power loss nor production storage.

## Read-only projections

Expose destination(state, event) on each target for existing owners of
durable state. It returns the same next state as the generated machine,
with no dispatch, storage or authorization. Invalid numeric inputs in
JavaScript fail with InvalidInput. TypeScript also exposes actionFor(state, event) as a read-only projection
of the original action label, or null for a wait. It applies the same input
validation as destination. The effect enum and dispatch stay private. The
Node probe checks both projections against every TLC row. Neither projection
is an external command API or evidence that an effect completed.
Application policies and their tests belong to their consuming applications.

## TypeScript finite decisions and action dispatch

A policy may declare a top-level MachineRules == record in its own module.
Each named function maps the complete Cartesian product of a nonempty
record of finite facts to one scalar. Use identifiers for names and string
values, booleans for flags and nonnegative 32-bit integers for counts.
Each input axis uses one scalar type. TLC evaluates every row, including
unreachable combinations and any policy assertions. Limit the sum to
65536 combinations in total, 32768 per rule, 16 fields per rule, 512 rules and 512 values per axis.
Export these as optional canonical JSON rules with sorted axes and a dense
row-major result vector. Validate structure and completeness on build,
compare against the TLC oracle on check and replay every vector through the
compiled TypeScript on verify. Display fact inputs and results in the HTML.
Canonical JSON and inspection preserve distinct typed results, including
`false` and `"false"`. Reject colliding JS action keys only when generating
TypeScript dispatch. Rules require --targets ts for language generation.
Other policies keep their existing API, artifacts and verification on all targets.

Machine.rules exposes typed pure decision functions. Reject missing, extra
or out-of-domain facts with InvalidInput before dispatch. Machine.act selects
exactly one named callback using a string decision with exhaustive bindings.
Use fresh facts on each call. Never retain inputs or hold a lock in generated
code. Callbacks own effects and report results to their caller, including
errors. These helpers do not commit a transition or grant permission to
repeat an effect. A consumer must validate the live snapshot when committing
side effects. The graph continues to validate every action result. Verification
of decision tables alone does not prove the host supplied accurate facts.

### Typed external command projection

For TypeScript policies with MachineRules, Machine.route(command, state)
projects an external command at an observed lifecycle state to its named
action. The generated types admit only pairs that produce an action, using
the original TLA+ labels. The runtime rejects unknown names, result events,
waits and transitions with no effect before dispatch. Verification checks
every state and command pair against TLC, including denied pairs.
This projection does not authorize a snapshot, read storage, perform the
action, or advance a running transaction. A host may use the label with
Machine.act after revalidating ownership. Existing command bindings, outcome
checks and the durable recovery contract remain unchanged.

### Exhaustive finite action dispatch

For TypeScript policies with MachineRules, Machine.flow(name, facts, actions)
evaluates the named rule against its generated table and invokes one action.
The action map must cover every result (including true/false and numeric
keys, using their JS property names). Reject ambiguous keys, unknown rules,
invalid facts, inherited or missing handlers and accessors before running
any action. Handlers receive no arguments. Return the chosen handler's
value or promise unchanged and propagate its exception. The verifier checks
dispatch as well as the pure result on each TLC vector. This stateless
operation works within an existing command or between externally owned
transactions. It never authorizes snapshot restoration or substitutes for
the command runner's result, storage or recovery checks.

## Optional TS execution owners and synchronous projection

The flags --sync and --owner are mutually exclusive. Reject their combination
before reading the input or writing any files in generate, build, check and verify.
The opt-in --owner flag adds a command owner to TS generation, build, check, verify
and instrument. The ordinary Machine API and its Busy semantics are unchanged.
createWriter serializes storage operations in FIFO order in one JS heap.
createOwner keeps one durable command slot per storage key. The host must
exclude other writers for that key and never reuse operation IDs. Storage
compares the entire previous immutable record and persists its replacement
atomically. An admitted operation carries its symbolic seed and input, opaque
application data and the generated machine checkpoint. No enum ordinals on
disk. Admission and each checkpoint run through the writer. Action I/O runs
outside it. Actions stage immutable replacement data for the next successful
checkpoint. Reject stale operations, invalid results, storage conflicts and
overlapping commands. Explicit cancellation by operation ID durably fences
a running command before admitting a replacement. This is only safe for
revocable work. It cannot reverse external effects. An interrupted active
command must resume using its saved entry and Resume mappings. Never retry
a non-idempotent operation without checking external evidence. start(id,data) joins the same live request and resumes unfinished work before a new admission. A finished
operation retains its last receipt until the next admission. No cross-process
locking, unbounded history, or guarantee of exactly-once external I/O.

--sync emits only the lightweight `<Module>Sync.ts` facts module (plus
canonical JSON) for a policy with MachineRules, omitting the stateful
`<Module>Decisions.ts` output when callers consume synchronous projections
alone. It exposes synchronous exhaustive flow dispatch independent
of the command engine. Verify still compiles a temporary stateful runner to
replay TLC transitions and replays every exported fact vector against
the sync module too. --replay-native on TS verify compiles temporary Swift and
Kotlin transition graphs against the same TLC oracle without TS-only rules.
It does not ship native business rules or verify the TS owner on native.

Owner bindings include every reachable inspection and its successors. Missing
bindings fail before effect execution. stage(step, data) accepts data only for
the active operation's current pending step. operationPolicy identifies the
compatible journal. An adapter with authoritative external evidence may
reconcile incompatible journals separately, never reinterpret them as current.
Instrumented recovery records the restored input and checks the actual
inspection route separately from external command coverage. An invalid
outcome fails binding verification even when caught. Read the baseline
before writing the current report. A coverage regression must preserve the
previous baseline even if both paths name the same file.

For transient UI actions --owner also exposes createCommandHost and
connectCommands. The background host owns command execution. Only a session
ID, fingerprint, state, command, action method, step and outcome cross the
transport. The client owns its action closures. Clients must allocate a fresh
unique ID per call. Each result must match the current request. Abandoning a
call releases its session. A disconnected UI must reconcile from storage on
restart. Sessions do not confer write authority, persist across process loss
or replace authorization and concurrency controls for external effects.

### Durable command replies (TypeScript --owner)

createCommandHost(storage) accepts an optional exclusive BG CommandStorage
adapter. The adapter atomically compares and replaces an opaque string or
rejects with a conflict. Without it, the existing in-memory behavior applies.
Persist each requested action before sending it and its accepted result before
returning the next step. Store only policy, opaque ID, symbolic entry, method,
step, symbolic results and time. Never store action data or executable code.
On BG replacement, reconstruct the command from its validated history in a
private Machine, supplying only recorded outcomes. Do not invoke UI handlers
during reconstruction. Only a matching live reply may advance the command.
An exact retransmission of the last return gets the committed response.
Reject stale steps, malformed history, duplicate opens and mismatched returns.
A fresh open can retire an unreadable ledger with the same compare-and-set.
Isolate malformed or duplicated session IDs without invalidating independent
sessions. Never reconstruct a result from damaged data. A return for damaged
state fails closed. The caller reconciles effects using the live target.
Optional client retry resends a lost return once without rerunning the action.
Keep up to 128 active sessions, expire abandoned sessions after 24 hours
and retain the 32 newest completion receipts. Apply these limits after isolating damaged
IDs, even when duplicates enlarge the stored array. The 512-step budget
applies. New policies retire incompatible sessions on the next open. The
caller must never reuse IDs. A lost UI cannot be restored from result names.
It must reconcile live storage through a fresh command. Never use the bridge
to automatically repeat a native effect after process loss. Recovery of an
operation already joined by start preserves the original and joined request
IDs across retries of either ID. Reject a third ID with Busy until completion
or cancellation by either ID. Save the join before invoking a recovery action.
The owner also rejects checkpoints unreachable at the recorded step from
its declared entry, including invalid pending flags. Owner checkpoints use the
cumulative Machine step domain through 2147483647. Each resume gets a fresh
512-step budget. Verification accepts
implicit sparse no-op continuations. A logged external wait counts for a
command only when that command has no productive initial entry.

### Command phases and interrupted replies (TypeScript --owner)

An entry may be consumed as a single phase via runPhase. The generated type
binds the initial action to its exact result union. Validate the state, command
and every own continuation before starting I/O. Select the continuation for
the actual result with the successor state and action supplied by the table.
This ends at that boundary. It cannot implicitly execute a second action.
For a first action with no result, pass empty exits. Execute the action once,
validate its null result, and return null without invoking a continuation.
Verify the bounded phase trace separately and credit only its executed action.

A connected client can bind read-only probes to an interrupted return. After
transport failure ask the durable owner whether the exact step was committed.
A matching committed reply wins. Otherwise the owner must atomically replace
the pending method with its declared, distinct Resume method before returning
the probe request. Fence stale or unsolicited replies and validate the probe
result against its own contract. An exact probe retry after a lost response
returns the same pending inspection. Retry each probe exchange once on
transport failure. Never accept self-replay or a null inspection result as
durable command receipt evidence. Ordinary Machine recovery still permits
declared self-replay. Replaying symbolic history never repeats I/O.
Clients without probes retain the retransmit-once contract. A lost UI still
requires a fresh flow against current business receipts.

When --strict-bindings is enabled, verify requires a binding trace and zero
unobserved action results even when a baseline exists. Count phase and probe
evidence only after checking the actual route. Limit the aggregate finite
fact table to 65536 combinations and each rule to 32768 combinations. Keep
the separate decision-table bound unchanged.

With probes, capture recovery-only continuations before opening the transport
and include recovery exits in the connected return type. The pendingAction
helper returns the action only for an active, reachable, same-policy pending
checkpoint. An invalid receipt is never a reason to execute an effect.
