# Update policy

[UpdatePolicy.tla](UpdatePolicy.tla) is the only policy input. Keep
[Delivery](../Delivery.tla) for a smaller introduction. From the package
directory, with the [toolchain](../../README.md) installed, run

```sh
yarn build
node lib/cli.js verify examples/update/UpdatePolicy.tla --out examples/update/generated
```

Use `generate` in place of `verify` after intentionally changing the
policy. Commit all four outputs together. No scenario or model config files.

## Commands and waits

Use one immutable release snapshot, one durable owner and one machine per
transaction. After recovery, send the command appropriate to the new input.
A completed send can leave the transaction waiting.

| Phase | Input and policy behavior |
| --- | --- |
| Assess | Check reads the candidate. Shell updates take precedence. An explicit empty release list with a custom bundle queues the built-in target. An omitted version alone cannot request that switch. |
| Consent | Accept starts a manual, desktop opt-out or forced update. Cancel dismisses an offer or store prompt. Force ignores Cancel. Store acceptance opens the store and waits for confirmation. |
| Delivery | Silent, seamless and rollback may start automatically. A delta needs a valid signature before reconstruction. A missing baseline or incompatible patch requires a persisted full-download descriptor. A failed write or security rejection stops. A transient failure waits for RetryDue and a fresh budget check. |
| Installation | A verified, prepared manual or forced target waits for InstallNow. Desktop manual, silent and rollback tasks wait in Pending. Seamless tries the gate immediately. Startup or InstallNow rechecks a waiting gate. A missing older custom target may queue the built-in target. |
| Confirmation | Handoff waits in Confirm. Startup checks the running target. Active completes, boot rollback quarantines the target, and supersession stops without credit. Interrupted Apply and OpenStore inspect evidence before doing anything else. |

Withdraw stops a waiting transaction before handoff. Busy owners reject
reentry. The host must persist invalidation, cancel outstanding work and
revalidate identity immediately before irreversible operations. Results
from another transaction must never reach this machine.

## What is checked

The generated probes supply simulated action outcomes on Node, Swift and
Kotlin/JVM. TLC checks every decision and explores the runtime protocol.
The monitor at the end of the policy tracks the selected target, immutable
mode, proof of verification, fallback receipt and handoff. It checks that
queued work yields control, including during recovery. The verifier builds
paths across multiple sends to both Completed and Stopped. A path to an
end still depends on the host supplying wakeups and observations.

[The TypeScript demo](actions/demo.ts) loses two acknowledgements during
one silent update. It resumes after persisting the full-download descriptor
and again after handing off the installation. Only the next startup with
positive activation evidence completes the transaction.

## Host responsibilities

- Supply accurate version comparisons, explicit bundle count, pinned mode,
  descriptor identity, verified artifacts, target withdrawal and actual
  activation evidence. Persist the effective rollback target. A retry reads
  the same release and honors a previous full fallback. A durable budget
  and clock determine when another attempt is available.
- Provide exclusive ownership across JS heaps or processes, atomic checkpoint
  replacement and transaction/step receipts. Make repeatable actions
  idempotent. Throw on inconclusive recovery evidence to retain intent.
- Expose distinct delta, reconstruction and full-download operations before
  adopting this policy. Existing SDKs may already perform internal fallback.
  Running both layers could download the same artifact twice.

The example has no real network, signature verification, installer, storage
or device integration. No app or SDK behavior changes.
