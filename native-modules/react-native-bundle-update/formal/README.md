# OTA diff recovery

Edit [Policy.lean](Policy.lean) to change selection, restart markers, transfer
recovery or reconstruction recovery. Its ordered rules have two consumers.
Lean evaluates them to prove invariants and produce test cases. [Generate.lean](Generate.lean)
renders the same rules as production TypeScript, Swift and Kotlin functions.
The SDK includes those sources and has no runtime dependency on Lean.

Use Lean 4.24.0 on PATH or let elan read the local `lean-toolchain`.
Run these commands from the package root.

```sh
bash formal/generate.sh --write
bash formal/generate.sh --check
```

Commit the rules, proofs, three sources and both fixtures together. The
`ota-policy` job checks the proofs and compares regenerated files byte for
byte. The required native gate checks this job for affected builds. Node,
SwiftPM and Kotlin tests compare compiled decisions with Lean's evaluator for
all 32 selection combinations and 88 representative error cases. See
[the test commands](../tests/README.md).

## Boundary

- The adapter resolves the target and checks the digest before reporting
  matching session and persisted markers. Native clients can finish a valid
  full archive before selecting a diff. Desktop can explicitly force full.
- `resume` returns an interruption to the caller while retaining progress.
  Android handles HTTP retries in the transport. `full` requests the existing
  full verification path. It never approves a bundle.
- `integrityRejected` distinguishes a terminal integrity error from recoverable
  patch damage. It comes from tagged verification errors on Node and the
  typed integrity error on native. `discard` rejects the operation and allows
  cleanup only after local ownership checks. `stop` propagates the error.
- The proofs cover the interpreted rules. The source renderer, platform error
  classification, persistence, race handling, signature verification and
  execution of actions still require code review and integration tests.
  Changing an adapter alone does not necessarily require a new proof.
