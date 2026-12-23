# TLA+ decision code generation contract

Status: implemented and tested on Node, host Swift and Kotlin/JVM. This build-time CLI turns finite, deterministic decisions
into versioned data and embedded lookup tables. It implements no updater.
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

Each module exposes `<Module>Decisions.start` and `decide(state,event)`, returning
nextState and effect strings. Unknown inputs yield null (Swift nil) and must
not authorize an effect. The immutable lookup table belongs to its runtime.
There is no runtime JSON, resource lookup, mutable shared state, scheduling or
I/O. The host classifies events, persists facts, dispatches effects, reconciles
launches and handles cancellation. Keep nondeterminism in the environment.

## Conformance and acceptance

A failed invocation exits nonzero. Check and verify never refresh outputs.
Verify compares the start value, every pair and unknown inputs on Node, host
Swift and Kotlin/JVM. Check the committed example before regenerating anything
in CI. Failure cases include invalid policies, malformed data, artifact drift
and a wrong effect in compilable code. Neither a deterministic expression nor
correct input classification follows from this finite check. Verify temporal
properties with a separate lifecycle model reusing Decide. Device packaging,
concurrency and interruption recovery require consumer tests.

## Implementation and evidence

- src/export.ts enumerates the input product and evaluates ValidDecision.
- src/table.ts checks the interchange format and compares decoded rows to TLC.
- src/render.ts emits the embedded tables. src/verify.ts and src/runner.ts
  compile and run independent probes. src/cli.ts owns outputs and cleanup.
- examples/Delivery.tla and examples/generated are the checked-in reference.
  test/cli.test.mjs covers the split build, invalid data and drift controls.
