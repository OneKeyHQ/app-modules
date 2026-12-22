# Range Downloader Native Contract

Status: Native source updated; Android arm64 AAR/Nitro C++ and iOS wrapper host builds plus focused native range checks passed. Device transfer and cancellation acceptance remain pending.

The native downloader owns concurrent segment transfer, bounded retries,
cancel handles, and fallback to a caller's single-stream path. Android callers
observe `CancelHandle.aborted` only after explicit caller cancellation; an
internal segment fallback or failure stops sibling workers for that transfer
without marking the caller cancelled. A subsequent transfer can use the same
parent cancellation handle and gets independent worker-stop state.
Callers may inspect `PermanentHttpException.code` and `TransientHttpException.code`
when a typed HTTP failure escapes a probe or segment. Only typed transient HTTP
and socket or HTTP framing failures use the existing bounded retry budget; TLS, storage, and
unknown failures leave that loop immediately. A short 206 segment body is a
recoverable protocol failure: Android keeps the segment bytes for the next
caller retry and reports a typed network error. iOS passes the original error or
HTTP status as the last element of its in-process result tuple, without a new
Nitro field. Unsupported ranges still fall back to a single stream. A native
caller may set a maximum total size. A larger probed or restored total is
rejected before accepting the run. Callers without a maximum keep the existing
path. Cancelling
an active iOS run completes its pending continuation once. Cancellation reserves
the channel/task identity through task cancellation and artifact cleanup; repeated
cancel calls join that cleanup. Segment callbacks belong to the run that created
or adopted their URLSession task, so late callbacks cannot write to or complete a
replacement run. Cancellation waits for already-entered file writes before
deleting artifacts, while newly arriving callbacks cannot restart segments or
write files. The owning updater must not parse
exception prose for status. Runtime acceptance of the enclosing update flow
remains with each updater.

## iOS cold background session recovery

Status: Implemented in native iOS source and verified by deterministic SwiftPM
tests, macOS host production `RangeDownloader` harness tests, and `iphoneos`
SDK typechecking. Real `nsurlsessiond` cold relaunch and physical-device BFU
(Before First Unlock) runtime acceptance remain pending.

### Scope and boundaries

- Applies to iOS only. Android, Desktop (`./node`), JS/Nitro public types,
  existing range validation, retry/cancel ownership, and SDK ABI are unchanged.
- Cold background event handling MUST NOT initialize Nitro, React Native / JS,
  or MMKV, and MUST NOT require unlocked user storage to accept or drain a
  background `URLSession`.

### Objective-C bridge (`OneKeyRangeDownloaderBackgroundBridge`)

- Exported ObjC-visible class `@objc(OneKeyRangeDownloaderBackgroundBridge)`
  inheriting from `NSObject`, with class method:
  `+ (NSNumber *)handleBackgroundSession:(NSString *)identifier completionHandler:(void (^)(void))completionHandler`
  (selector `handleBackgroundSession:completionHandler:`).
- Returning `NSNumber` (boxed `BOOL`) allows host `AppDelegate` callers to
  invoke the bridge dynamically via `NSClassFromString` + `perform(_:with:with:)`
  with a `@convention(block) () -> Void` handler without importing Nitro or
  booting the JS runtime.
- Ownership validation:
  - Owned identifiers are `so.onekey.rangedownloader.bg.<channel>` for exact
    known `DownloadChannel` values (`bundle`, `apk`, `chart`, `firmware`), plus
    the known legacy bundle-update identifier
    `so.onekey.bundleupdate.concurrent.bg` (exact match or with a `.` suffix).
  - Unknown identifiers MUST be rejected statically BEFORE touching
    `RangeDownloader.shared`, precreating any directory, creating a
    `URLSession`, storing state, or invoking `completionHandler`.
- Owned identifiers instantiate `RangeDownloader.shared`, store
  `completionHandler` before reconnecting the background `URLSession`, and
  route through `attachBackgroundEvents(identifier:completionHandler:)`.
- Callback completion contract:
  - Each stored completion handler is invoked **at most once** and on the main
    thread when `urlSessionDidFinishEvents(forBackgroundURLSession:)` fires.
  - If a duplicate handler arrives for the same identifier before the prior one
    completes, the superseded handler is completed once on the main thread
    rather than leaked, and the new handler becomes the live one.
- The legacy `NotificationCenter` observer (`RangeDownloaderBackgroundEvents`)
  routes through the same ownership check and `attachBackgroundEvents` path.

### Durable cold-relaunch segment association, run nonce manifest, and staging

- Colocated protected resume manifest (`<destFilePath>.cold-resume`):
  - Before enqueuing cold-recoverable tasks for a run with a strong `ETag`
    (RFC 9110 quoted non-weak validator, length `2...256` bytes, no inner
    quotes or control characters, rejecting `W/` / `w/`), the downloader reads
    or creates `<destFilePath>.cold-resume` under Class B
    (`completeUnlessOpen`) or stronger existing protection (preserving Class A
    if either the old manifest or the temp file is already stronger; never
    Class D).
  - New manifests are created by creating an empty temp file first, applying
    and verifying Class B+ protection BEFORE writing the tiny encoded JSON via
    `FileHandle`, closing and re-verifying protection, then installing via
    remove+move and re-verifying at the final path (no unprotected metadata
    write). Replacement is fail-closed: if moving the new temp file fails after
    removing an old manifest, any partial destination is removed and
    `prepareRunNonce` returns `nil` (disabling cold staging for that run).
  - The manifest stores only `{ version: 2, identityDigest, nonce }`, where
    `identityDigest` is the SHA-256 of `(channel, taskIdDigest, destDigest,
    urlDigest, finalURLDigest, etagDigest, total, segmentCount)` (binding both
    the original HTTPS request URL and the probe's final HTTPS response URL)
    and `nonce` is a 128-bit random lowercase hex token (`32` hex chars). No
    secrets, raw destination paths, URLs, or tokens are written.
  - A fresh `download()` reuses an existing manifest's `nonce` ONLY when the
    manifest is a regular file (not symlink), readable with protection
    `>= completeUnlessOpen`, valid v2 JSON, and its `identityDigest` matches
    the current `(channel, taskId, destination, original URL, final HTTPS
    response URL, strong ETag, total, range plan)`. If an existing regular
    Class B/A manifest cannot be read due to a permission/protection error while
    protected data is currently unavailable (`isProtectedDataAvailable == false`),
    `prepareRunNonce` MUST NOT delete the manifest or run `beforePublish`
    cleanup; it throws `ProtectedDataUnavailableError` (which also bridges via
    `CustomNSError` to `NSURLErrorDomain` / `URLError.timedOut` once a bounded
    wait expires, so older consumers such as `@onekeyfe/react-native-bundle-update`
    `6.9.0-16` map it to retryable `TIMEOUT` rather than `UNKNOWN_ERROR` or
    `STORAGE_ERROR`). `download()` runs the same non-blocking bounded
    `protectedDataDidBecomeAvailable` deferral for locked manifest reads as for
    locked assembly (honoring cancellation and wall-clock deadline, holding no
    locks or `activeFileMutations` while waiting), and if the bounded wait times
    out returns `.fallbackTransient` (`.transientNetwork`) carrying
    `ProtectedDataUnavailableError(timedOut: true)` while preserving the
    manifest, valid `.segN` files, and staged entries without downgrading
    protection. Prior v1 manifests (which
    lacked `finalURLDigest` evidence) fail reuse and trigger safe invalidation
    and redownload. Otherwise `prepareRunNonce` MUST remove any existing stale
    regular manifest (failing closed without deleting non-regular paths such as
    directories or symlinks) and run a throwing pre-publish cleanup hook BEFORE
    creating or publishing the fresh manifest and `nonce`. That pre-publish
    cleanup invalidates prior staged entries for the run/destination and removes
    only canonical regular `<dest>.seg<N>` artifacts (canonical nonnegative
    decimal index without leading zeros such as `.seg0009`) and regular
    `<dest>.partial`. Unrelated siblings (including zero-padded `.seg0009`
    files or directories) MUST be preserved, and any exact canonical artifact
    path occupied by a non-regular entry (directory, symlink, etc.) MUST NOT be
    deleted and MUST fail safely before accepting or writing artifacts. If the
    pre-publish cleanup fails (or the process dies before it completes), no
    fresh manifest is published and the failure propagates out of
    `validateSavedSegments` so neither the current run nor a subsequent launch
    can reuse stale direct segments. This causes at most a one-time redownload
    of old transient segments that lack a matching manifest; user data is
    unaffected, and legacy in-process behavior outside the strong-validator
    cold-resume path is unchanged.
  - If creating, protecting, or installing the new manifest fails after
    pre-publish cleanup succeeds (for example, unavailable file protection),
    `prepareRunNonce` removes any partial manifest and returns `nil` (disabling
    cold staging and falling back safely to legacy v1 `taskDescription` without
    crashing), while the prior stale manifest and stale direct/staged artifacts
    are already removed so a later run cannot accept a stale identity. On the
    legacy v1 / non-strong-ETag path (`strongETag == nil`), any stale
    `<dest>.cold-resume` manifest and staged entries are also removed without
    failing the run.
  - Explicit `cancel`, `discardArtifacts`, permanent fallback, SHA-256
    mismatch, successful completion, 416 object-change re-probe, and external
    directory deletion (e.g. Quick Fix removing `onekey-bundle-download/`) all
    invalidate `<destFilePath>.cold-resume`, preventing any stale cold callback
    from resurrecting artifacts across process death.
- Persisted `URLSessionTask.taskDescription`:
  - Cold-recoverable v3 format (when strong `ETag`, final HTTPS response URL,
    and run `nonce` exist):
    `okrd3|<channel>|<segIndex>|<start>-<end>/<total>|<urlDigest>|<finalURLDigest>|<etagDigest>|<destDigest>|<taskIdDigest>|<nonce>`
    (bounded `<= 512` bytes; all digests are 64-char lowercase SHA-256 hex).
  - Deprecated v2 descriptors (`okrd2|...`, lacking `finalURLDigest`) MUST fail
    closed on cold completion (no staging), MUST NOT be adopted during live
    reconciliation (cancelled so a fresh v3 task starts), and remain cancellable
    by `cancel()`.
  - Legacy v1 format (`<channel>|<taskId>|<segIndex>`, including empty and
    pipe-containing `taskId` values previously accepted by v1) remains decodable
    for in-process callbacks, cancellation, and unbound live-task adoption. A
    cold completion with legacy v1, deprecated v2, missing, or malformed
    `taskDescription` MUST fail closed (no staging) and re-download cleanly on
    the next run.
- Cold completion (`urlSession(_:downloadTask:didFinishDownloadingTo:)` with no
  active in-memory `RunState`):
  - If an active run or in-progress cancellation exists for `(channel, taskId)`
    before OR after staging, cold staging MUST fail closed / remove the entry.
  - Before staging, the callback validates:
    1. Session matches the channel's owned session; v3 descriptor parses cleanly
       with valid range `0 <= start <= end < total` and valid 32-hex `nonce`.
    2. Original request URL is `https://` and matches `urlDigest`; HTTP
       response URL is present, `https://`, and matches `finalURLDigest`;
       current request URL (if present) is `https://` and matches
       `finalURLDigest`.
    3. Original request `Range` equals `bytes=<start>-<end>` and `If-Range` is
       a strong `ETag` matching `etagDigest`.
    4. Response is HTTP `206`, `Content-Type` is not `multipart/byteranges`,
       `Content-Range` parses strictly as a single complete `bytes` range
       (`bytes <start>-<end>/<total>`, rejecting combined headers, non-`bytes`
       units, extra slashes, overflow, or out-of-range bounds) matching
       `<start>-<end>/<total>`, and response `ETag` is a strong `ETag` matching
       `etagDigest`.
    5. `location` is a regular file (not a symlink or directory) whose byte size
       equals `end - start + 1` and is within the per-segment cache cap.
  - Verified bytes are moved into an app-private cache root
    (`<Caches>/so.onekey.rangedownloader.coldstage`) under a full-digest opaque
    filename `<destDigest64>.<runDigest64>.<segIndex>.<entryDigest64>.seg`
    (`< 255` bytes; `entryDigest64` hashes the full v3 descriptor including
    `nonce`). Cold callbacks NEVER write directly to caller paths.
- Bounded stage cache limits and fail-closed eviction:
  - Per-segment cap: `64 MiB` (`67,108,864` bytes).
  - Total stage cache cap: `256 MiB` (`268,435,456` bytes).
  - Maximum staged file count: `32` regular `.seg` files.
  - TTL: `24 hours` (`86,400` seconds).
  - All sweep, stage, adopt, and invalidate paths validate that the stage root
    is a real directory (not a symlink).
  - If directory enumeration fails during staging, or an unremovable invalid or
    expired entry is non-regular or has unknown size, staging/adoption MUST
    fail closed (never treat failure as an empty cache or count unknown size as
    zero). Byte totals use overflow-safe summation.
  - Eviction removes oldest entries by modification time and ONLY decrements
    counted bytes/files when deletion actually succeeds; if deletion fails and
    remaining entries still exceed `maxFileCount` or `maxTotalBytes`, staging
    refuses (fail closed).
- Adoption and live-task reconciliation:
  - During `download()`, inside `validateSavedSegments` (under
    `beginFileMutation(state)`), staged segments are adopted ONLY when a valid
    existing `<destFilePath>.cold-resume` manifest matched the run's identity
    and `nonce`.
  - Adoption re-checks the shared strict stage-entry eligibility predicate
    (canonical stage filename, regular file, exact length within
    `maxSegmentBytes`, age strictly `< ttlSeconds`, and protection
    `>= completeUnlessOpen`) so expired or quota-only residue whose removal
    failed during sweep is NEVER adopted even if `moveItem` would succeed.
    Adoption refuses to overwrite any existing file/symlink at `<dest>.seg<idx>`,
    uses atomic same-volume `moveItem` only (no unprotected cross-volume copy
    fallback), and verifies protection at the destination after move. If
    post-move protection verification fails, adoption removes its own moved
    result and returns `false`; if removing that moved unsafe file also fails,
    adoption throws so `validateSavedSegments` invalidates `<dest>.cold-resume`
    and fails closed, preventing either the current run or a later run from
    using the unsafe file.
  - In `reconcileAndStartTasks`, live v3 tasks are adopted ONLY when
    `ranges.indices.contains(idx)`, no duplicate task is already adopted for
    `idx`, `<dest>.seg<idx>` does not exist, `originalRequest` `Range` and
    `If-Range` match the exact fresh probe, and the v3 descriptor matches the
    run's original URL, final HTTPS response URL, strong ETag, total,
    destination, and `nonce` (even when `maxTotalBytes` is `nil`); mismatched,
    deprecated v2, or duplicate tasks are cancelled. Live 206 responses and 416
    re-probes also verify that the final HTTPS response URL has not changed
    before stashing or mixing bytes. When the current run has a bound
    `coldRunNonce`, every matching legacy v1 or deprecated v2 task for the same
    `(channel, taskId)` is cancelled regardless of `maxTotalBytes` without
    claiming ownership or marking the segment live, so a fresh v3 request is
    enqueued; unbound legacy runs (`coldRunNonce == nil`) preserve existing v1
    adoption behavior.
  - Live 206 `ETag` verification in `didFinishDownloadingTo`:
    - When the run captured a validator (`state.etag != nil`), an explicit
      conflicting response `ETag` (different validator, weak validator when a
      strong validator was probed, or malformed validator) MUST fail permanently
      before stashing bytes even when `finalURL` and `Content-Range` match.
    - When the run is bound to a strong-ETag `coldRunNonce != nil`, a 206
      response that omits `ETag` MUST also be rejected before stashing so a
      bound resume identity never accepts bytes without validator evidence.
    - On unbound legacy runs (`coldRunNonce == nil`), runs without an `ETag`
      keep existing behavior and runs with a probed validator preserve
      compatibility with intermediaries that omit `ETag` on 206 while still
      rejecting any explicit conflicting `ETag`.
  - Canonical direct artifact safety: `validateSavedSegments`,
    `removeDirectSegmentArtifacts`, `cleanupSegments`, `discardArtifacts`,
    `didFinishDownloadingTo`, `concatenateAndFinish`, `allSegmentsPresent`, and
    `hasArtifacts` MUST recognize only canonical nonnegative `.segN` names and
    regular files, MUST preserve unrelated siblings (including zero-padded
    `.seg0009`), MUST NEVER recursively delete directories or delete symlinks,
    and MUST fail safely on exact canonical path collisions before accepting or
    writing artifacts.
  - Strict `Content-Range` parsing: probe, live 206 validation, segment budget
    checks, firmware artifact validation, and cold completion share one strict
    complete `bytes` `Content-Range` parser (also supporting legitimate 416
    `bytes */<total>` where total-only parsing is used) that rejects combined
    headers, non-`bytes` units, extra slashes, overflow, and out-of-range
    bounds.

### Protected data and BFU (Before First Unlock)

- Staged payloads, the stage directory, and `<destFilePath>.cold-resume` MUST
  NOT lower file protection and MUST NOT create Class D (`NSFileProtectionNone`)
  payloads.
- Before moving a cold temp file into the stage cache, its current protection
  is read (unknown/unreadable protection fails closed) and upgraded on the temp
  file to at least Class B (`completeUnlessOpen`), preserving stronger Class A
  (`complete`), then verified before move and re-verified after move so there
  is zero Class-D window in the stage cache.
- If filesystem protection or temp-file access makes safe preservation
  impossible before first unlock (for example `EPERM`/`EACCES`, unknown class,
  or post-move verification failure), cold staging MUST fail closed (leaving
  the OS to delete the temp file, or removing any moved file on post-move
  failure) and still complete the background completion handler once
  `urlSessionDidFinishEvents` drains. Missing segments retry after unlock.
- Protected-data assembly and SHA-256 integrity boundary:
  - Both the ready-on-disk fast path and delegate-completed runs converge on a
    single async assembly + SHA-256 verification boundary in `download()`
    (never running file assembly synchronously on the `URLSession` delegate
    queue). SHA-256 is verified on the assembled `.partial` file BEFORE moving
    it to `<destFilePath>` and BEFORE cleaning up `.segN`, so a lock-induced
    reopen failure during assembly or checksum reading never destroys valid
    adopted `.segN` segments or treats a permission error as a checksum
    mismatch.
  - If opening a Class B/A segment, `.partial`, or checksum handle fails with a
    permission/protection error (`EPERM`/`EACCES`/`NSFileReadNoPermissionError`
    /`NSFileWriteNoPermissionError`) while protected data is currently
    unavailable (`UIApplication.isProtectedDataAvailable == false` on iOS, or
    injected test adapter), any incomplete `.partial` created by that attempt is
    cleaned up BEFORE releasing `activeFileMutations` (so a cancelled run can
    never delete a replacement run's `.partial`), the downloader releases its
    active file-mutation reservation without holding locks or the delegate
    queue, waits non-blockingly for `protectedDataDidBecomeAvailable` with
    race-safe observer/cancellation-hook registration (handling synchronous or
    early observer delivery without leaking observers, hooks, or timers, and
    never calling `DispatchQueue.main.sync` while holding run/cache locks)
    within a bounded retry/wait window honoring cancellation and the run's
    wall-clock deadline, and then revalidates and retries assembly from scratch
    without downgrading file protection.
  - Unlocked filesystem permission errors (`isProtectedDataAvailable == true`)
    fail immediately without waiting (propagating the real OS error, never
    wrapped as `ProtectedDataUnavailableError`). Cancellation during the wait
    wakes immediately, returns once, and does not delete unrelated files.
    Cancellation also takes precedence over every terminal failure path in
    `download()` (including SHA-256 verification mismatch and generic/fallback
    catches): whenever `clearRun` loses ownership to `cancel()`, `download()`
    MUST suppress stale fallback events and return the transient cancellation
    result rather than a permanent outcome. Exhausting the bounded wait or
    deadline returns `.fallbackTransient` (`.transientNetwork`) with
    `ProtectedDataUnavailableError(timedOut: true)` while preserving valid
    `.segN` segments and `.cold-resume` for retry after unlock.
- Stall watchdog lifecycle across protected-data deferral:
  - `runDownloadLifecycle` MUST NOT start the bytes-stalled watchdog before
    `validateSavedSegments` (including any protected-data manifest deferral)
    completes.
  - When missing segments remain after validation, the watchdog MUST start at
    most once per run, immediately after confirming run ownership and
    non-cancellation, setting the network continuation, and resetting
    `lastProgressAt` at network phase start so protected-data lock delay is
    never charged toward the stall window.
  - Runs whose segments are already present on disk (assembly-only path) and
    runs cancelled while awaiting unlock MUST NOT start a stall watchdog or
    restart network tasks after unlock. Once the network continuation settles
    or cancellation takes ownership, any pending watchdog tick stops without
    rescheduling or affecting a replacement run.
- Verification gap: iOS Simulator does not enforce hardware Data Protection /
  BFU keybag locks. Deterministic unit tests verify pre-move/post-move
  protection upgrades, Class A preservation, Class D / unknown-class rejection,
  hard-cap enforcement on enumeration/deletion failure, manifest/nonce
  invalidation, injected protected-data lock/unlock/cancel/deadline assembly
  retries, and post-unlock missing-segment stall watchdog recovery / cancel
  isolation; physical-device BFU testing after reboot remains required for
  hardware keybag runtime acceptance.

## Node entry point

`@onekeyfe/react-native-range-downloader/node` provides the Desktop range
downloader and firmware artifact store through ESM and CommonJS. Importing this
entry does not initialize React Native or require Electron. The range downloader
owns the existing probe, parallel and single-stream transfer, resume manifest,
bounded retries and deadline, cancellation, checksum validation, and atomic
publication. Its default transport uses Node HTTPS. Callers may inject a
transport, which can report structured `NodeRangeDownloadError` failures.
Known download error codes and integer HTTP statuses from 100 through 599
retain their meaning across ESM and CommonJS. An HTTP status is accepted only
for `HTTP_ERROR` and feeds the same bounded retry policy. In a segmented
transfer, a returned or thrown HTTP 416 triggers a bounded metadata re-probe.
The refreshed URL, size, and validator govern the next transfer and resume
decision. A resumed single-stream request rejected with HTTP 416 discards
its partial and manifest before retrying from byte zero. The bundle updater
keeps its existing public download entry and translates errors at its boundary.
The range package does not depend on the bundle updater.
Both segmented and single-stream transfers report and checkpoint only bytes
successfully written. Short writes continue at the next unwritten position.
A write that makes no progress fails with `STORAGE_ERROR` and retains the
checkpoint for the bytes already written.

`FirmwareArtifactNode` owns the Desktop firmware cache. Its constructor takes
the managed cache directory and may accept a fetch implementation and artifact
error class. Electron supplies its session fetch and App error class. Standalone
Node uses its built-in fetch and the package error class. Existing hostname
admission, redirect policy, integrity checks, cache names, archive validation,
read limits, cancellation, and leases apply to both hosts. One authoritative
Desktop or standalone Node adapter owns each managed cache directory.

- Concurrent calls for the same firmware download token, task, and transaction
  share one transfer. Each successful caller is checked against its own size,
  checksum, and byte limit, and its own lease retains the returned artifact.
  Transaction cancellation stays in effect until its last lease and download
  are gone.
- A trusted SHA-256 can identify and promote a completed partial even without an
  expected size. If a range request for an incomplete partial returns HTTP 416,
  the store discards the partial and makes at most one request from byte zero
  under the original transfer deadline.
- A firmware HTTP 206 response must cover the requested offset through the
  last byte of a known total within the caller's byte limit. Its declared total
  must match any expected size, and the received bytes plus any resumed prefix
  and the final partial file length must equal that total before publication.
  These checks also apply when the caller supplies neither size nor checksum.
- Firmware ZIP validation counts files and directory entries toward the 4,096
  entry limit. Every archive must contain a materializable file, including when
  the caller omits expected entries.
- The store orders artifact removal with cache reuse, lease acquisition and
  reader opening. Active downloads, leases, readers, and archive materialization
  protect their artifacts during a sweep. At seven days, an inactive root-level
  `archive-<UUID>/` scratch directory may be removed. The sweep reports one
  deleted entry for the directory and the bytes of its regular files.
