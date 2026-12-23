# App Update Native Contract

Status: Android failure contract implemented in source; arm64 AAR/Nitro C++ host build and native wire/normalizer checks passed. Device download, cleanup, and installer acceptance remain pending.

## Purpose, ownership, and public API

Android downloads, verifies, and starts installation of an APK through
`downloadAPK`, `downloadASC`, `verifyASC`, `verifyAPK`, and `installAPK`. The
module owns the APK, partial segments, ASC sidecar, verified hash state,
notifications, and download cancellation. iOS update methods are existing
no-op stubs. Callers own release selection and user-facing retry decisions.

## Lifecycle and safety

Download progress events and terminal events follow the existing order.
Downloaded bytes are preserved when detached ASC verification is temporarily
unavailable; a dedicated deferred-verification exception marks this condition
and never authorizes installation. Clearing the cache can cancel an in-flight
download. `verifyASC` binds the detached signature to APK bytes; `verifyAPK`
checks package identity, downgrade, and signing certificate; `installAPK`
rechecks the file hash before launching the Android installer. Existing debug
verification controls retain their current gates.
`clearCache` blocks a new APK download while it owns cleanup and waits for the
active writer to finish before deleting files. If that wait times out or is
interrupted, cleanup rejects without deleting files; the old writer retains its
download slot until it exits, after which a new download may start.
Android APK downloads reject a reported size above 512 MiB with
`SECURITY_REJECTED` before starting concurrent range workers; the single-stream
path rejects once bytes read exceed that limit, before writing those bytes.

## Failure contract

The update steps are `download`, `downloadASC`, `verifyASC`, `verifyPackage`,
and `install`; `clearCache` and `clearApkCache` use `cleanup`. A rejected update
Promise and an `update/error` event carry only
`ONEKEY_UPDATE_ERROR:` followed by compact JSON with `code`, `step`, and
optional `httpStatus`. The fixed codes are `NETWORK_ERROR`, `TIMEOUT`,
`HTTP_ERROR`, `PACKAGE_MISSING`, `STORAGE_ERROR`, `INTEGRITY_FAILED`,
`INCOMPATIBLE`, `INSTALL_FAILED`, `CANCELLED`, `UNKNOWN`, `INVALID_ARGUMENT`,
and `SECURITY_REJECTED`. `httpStatus` is present only for `HTTP_ERROR` with an
integer status from 100 through 599. No message, cause, URL, path, stack, or
arbitrary field crosses this boundary.

Validation and boundary rejections use typed native errors at their origin.
Platform exceptions are classified by exception type, never English prose;
unclassified exceptions become `UNKNOWN`. Raw diagnostics may be written to
local native logs. Intentional cancellation and transient network/HTTP deferred
verification reject the Promise without a failure event. A nontransient
verification failure emits one safe `update/error` payload. Signature and hash
failures are `INTEGRITY_FAILED`.

## Conformance and acceptance

The Android source is `android/src/main/java/com/margelo/nitro/reactnativeappupdate/ReactNativeAppUpdate.kt`.
Focused native and bridge checks must cover HTTP status, network timeout,
missing APK, integrity and identity rejection, deferred verification,
intentional cancellation, unknown exceptions, and absence of raw paths from
Promise and event payloads. Source checks and host compilation are separate
from real-device install acceptance.

## Cross-platform update policy

The separate `./policy` export loads only JavaScript. It has no
Nitro initialization, React imports or platform side effects. Keep the
existing root entry and native APK interface unchanged. The package
owns `formal/UpdatePolicy.tla` and generated TS, Swift and Kotlin sources.
The pod and Gradle library expose UpdatePolicyDecisions to native owners.
Import Kotlin from com.onekey.appupdate.policy. A projection cannot authorize
I/O or replace APK verification. The JS entry works without native peers.
Only the host responsible for an operation may perform its I/O.

- Preserve strategy independently of store delivery and auto-download
  preferences. Store force cannot dismiss or download. Seamless may install
  an already prepared task on startup. A new download must yield first.
- Pin release identity and revision. Ignore stale responses, protect running
  work, reconcile replacement and withdrawal, and reject quarantined targets
  even for forced updates. Only explicit empty counts on a custom bundle
  can request a cold-start return to built-in.
- Preserve the failed stage, retry class and separate budgets. Keep signed
  URL refresh bounded. The SDK owns delta selection and fallback. Download
  fallback can use a session marker. Reconstruction requires a durable
  descriptor. Security rejection cannot authorize fallback.
- Reconcile prelaunch and legacy tasks before dispatch. Preserve app/build
  checks, attempt windows, per-process desktop compensation and quarantine.
  Never allow UI rollback. Missing older bundles may revert to built-in in
  the same startup. Recheck identity, expiry, cancellation, signature and
  revision at the actual handoff even after a queued authorization.
- Distinguish no handoff, deferred or cancelled install, unconfirmed install,
  restart-only recovery, rollback, supersession and confirmed activation.
  Preserve indeterminate intent until there is evidence. Never repeat an
  irreversible write solely because a timer elapsed.
- Runtime storage requires one owner and durable compare-and-set. Existing
  native/desktop prelaunch and legacy tasks retain ownership of their
  side effects. The pure decision API may be used by existing owners
  without starting a second machine. Trust clocks and platform evidence
  only at the host boundary. Old binaries retain their existing interfaces.

Verify with TLC, compiled Node/Swift/Kotlin replay and independent receipt
tests. Test the built subpath without loading the native root. Host tests
do not establish device installation or migration compatibility.

## Policy review

Keep the three prohibited commands explicit in the rules so reviewers can
distinguish intentional ignores from implicit waits. Forced prompts ignore
Cancel and cold rollback ignores InstallNow. Independent safety predicates
must still reject a prohibited transition. Preserve generated JSON and
checkpoint identity when adding this evidence. The CLI produces a separate
offline review artifact outside the SDK distribution.

Ship the Chinese guide beside the policy for offline review by the
codegen tool. Only the policy defines decisions and valid outcomes.
Keep review tooling outside the SDK runtime.
