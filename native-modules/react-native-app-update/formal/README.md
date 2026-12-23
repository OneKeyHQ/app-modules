# Update policy

Edit [UpdatePolicy.tla](UpdatePolicy.tla) only. From this SDK workspace with
the [generator toolchain](../../tla-decision-codegen/README.md) installed, run

```sh
yarn generate:policy
yarn test:policy
```

Commit the JSON, TypeScript, Swift and Kotlin outputs together. The CLI
derives action results from the producer groups and generates replay paths.
[Delivery](../../tla-decision-codegen/examples/Delivery.tla) is the small
standalone example. The SDK exposes the same pure `destination` operation on
all three targets. A projection returns a state and cannot run an action.

## Review command intent

Use the [generator command](../../tla-decision-codegen/README.md#review-decisions-offline)
to inspect the update flow. The optional `UpdatePolicy.review.json` contains
Chinese labels and review questions. It does not implement the policy.
After editing a label or a question, check the generated example against
the intended behavior. A question can select a shortest path without covering
every behavior. Try different results and inspect the full matrix as needed.

Run `yarn verify:policy --report /tmp/update-review` in this workspace.
Open `/tmp/update-review/UpdatePolicy.html` or download the `UpdatePolicy-review`
CI artifact. Pass `--baseline /path/to/old/UpdatePolicy.tla` to compare locally.
CI compares with the PR base when it already has this policy.

Start with the diff. A deleted rule may be deliberate, so check each loss
against the host and product requirements. In the command matrix, `Forced`
explicitly ignores `Cancel` through `Wait("Forced")`. An amber question mark
means no rule records the intent. Review whether the host can issue that
command there before adding a decision or an explicit wait.

## Transaction boundaries

| Phase | Evidence and ownership |
| --- | --- |
| Release | Check a fresh explicit zero count and an active custom bundle before comparing versions. An absent version alone is inert. Compare the shell version first, then bundle versions. Keep one immutable snapshot per owner. |
| Revision | Refresh idle work. Ignore stale responses, preserve running handoffs, retire withdrawn or changed targets, and consult the durable boot quarantine even after a force or retry. |
| Consent | Keep forced store prompts non-dismissible and allow another open. A disabled preference pauses automatic download. Accept or AutoEnabled resumes with the pinned strategy. |
| Delivery | Only the bundle SDK performs fallback. Transport failure may use a session marker. Missing or incompatible reconstruction needs a durable descriptor first. Reject untrusted input. Resume the failed stage, including signature retrieval or verification, after the appropriate budget check. |
| Ready | Manual and forced direct installs wait for a click. Desktop manual, silent and seamless yield after queuing. Only startup can dispatch a rollback. A missing older bundle may require immediate built-in recovery or cleanup. |
| Startup | Reconcile native prelaunch and legacy tasks. Check identity, build, age, attempt window and activation. Never infer success from a handoff. Recheck the live target, cancellation, signature and revision under the installer lock, even with a persisted Allowed result. |
| Recovery | Inspect interrupted writes. Throw on inconclusive evidence to retain the intent. Distinguish a confirmed non-start, cancellation, deferred install, restart-only failure and OS handoff. Credit confirmed activation only. |

## Verification boundary

TLC checks the decision domain and the interruption protocol. The finite
monitor checks proof ordering and whether queued work gives control back.
Automatic paths cover every reachable edge and check for a route to a
terminal state. No model can supply missing user input or OS evidence.
[The simulated transaction](demo.ts) loses two acknowledgements and checks
that it downloads and switches once.

The host supplies version comparisons, clocks, budgets, receipts and
exclusive ownership across JS heaps and processes. The numeric limits stay
in the App. Preserve the existing task format and startup guard on older
binaries. Never run a second delivery machine around an SDK call that already
downloads, reconstructs or switches. The public subpath supports a gradual
migration of those owners. Host replay uses simulated actions and storage.
Device acceptance and installer tests are separate.
