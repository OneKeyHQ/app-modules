# Storage schema compatibility

This native OTA guard replaces the bundle-update patch in
[app-monorepo#13012](https://github.com/OneKeyHQ/app-monorepo/pull/13012).
It prevents old JavaScript bundles from returning to retained AsyncStorage data
once either AppStorage or Jotai has started migrating to MMKV.

## Backward compatibility

| Native migration ledger                                | OTA `storageSchemaVersion`       | Result |
| ------------------------------------------------------ | -------------------------------- | ------ |
| Neither ledger started                                 | Missing or empty (legacy bundle) | Accept |
| Either ledger non-empty, including migrating/resetting | Missing or empty                 | Reject |
| Any                                                    | `mmkv-v1`                        | Accept |
| Any                                                    | Unknown non-empty schema         | Reject |

Existing JS/Nitro methods, required parameters, and generated bindings are
unchanged. Android's original two-argument layout validator remains available;
startup and extracted-bundle validation use the context-aware overload.
The migration decision is rechecked even when entry-bundle hashes are cached.
No storage data is deleted or migrated here, and the guard never opens MMKV or
AsyncStorage. It reads the host app's native preferences, shared by main/bg.

This does **not** retrofit migration support into an already installed old native
binary. MMKV-migration OTA bundles must target a host binary that includes the
migration native module; the existing app-version/build constraints still apply.
Rejecting legacy OTA bundles after migration is intentional data protection, not
an API-compatibility break. Shipping the module in an old, unmigrated app leaves
its legacy calls and unmarked OTA bundles supported.

## Shared BSDIFFZ1 decoder tests

[bsdiffz1.tsv](fixtures/bsdiffz1.tsv) is the common input to the Node, Swift
and Kotlin tests. Each reader runs the memory and file APIs on every row.
Successful cases must match the target bytes and written size. Corrupt data
must be eligible for full fallback. Resource limit violations must produce
a security rejection. Both errors must leave the destination absent.

The first 32 cases use the [App producer](https://github.com/OneKeyHQ/app-monorepo/blob/43ba2321b21f9990e6cc669d1d33d453152a8822/development/scripts/bsdiff.js).
Four synthetic successes exercise control alignment and byte wraparound.
The 40 negative cases cover header limits, malformed triples, stream
exhaustion, zlib errors and output bounds. Base and target patterns are
Base64 bytes repeated to their indicated byte lengths. A dash marks empty
or unused bytes. The patch column holds the entire patch in Base64.

CI runs these checks in the existing `test-integrity`, `native-linux` and
`android-unit` jobs. The checked-in data needs no App checkout during tests.
Use the Swift and Kotlin commands below from the module directory. For Node,
build the range downloader and this module, then run `yarn test:node`.

To review a fixture refresh, use Node 24.13.0 and an app-monorepo checkout
containing the pinned commit. From the module directory, set `APP_REPO` to
that checkout and run the following commands.

```sh
tmp=$(mktemp -d)
git -C "$APP_REPO" show 43ba2321b21f9990e6cc669d1d33d453152a8822:development/scripts/bsdiff.js > "$tmp/bsdiff.cjs"
node tests/fixtures/generate-bsdiffz1.mjs "$tmp/bsdiff.cjs" > "$tmp/bsdiffz1.tsv"
diff -u tests/fixtures/bsdiffz1.tsv "$tmp/bsdiffz1.tsv"
```

Review any changes before replacing the TSV. Preserve older release samples
when the producer evolves. Update the case counts when adding rows.

## Run the tests

From this module directory:

```sh
swift test --scratch-path /tmp/bundle-storage-schema-swift

# Kotlin CLI and a JDK are required; no Android SDK, JSI, or Gradle host is needed.
kotlinc android/src/main/java/com/margelo/nitro/reactnativebundleupdate/BundleStorageSchemaPolicy.kt \
  tests/kotlin/BundleStorageSchemaPolicyTest.kt \
  -include-runtime -d /tmp/bundle-storage-schema-tests.jar
java -jar /tmp/bundle-storage-schema-tests.jar

# Same CLI requirements; exercises the extracted-file verifier path helpers.
kotlinc android/src/main/java/com/margelo/nitro/reactnativebundleupdate/BundleVerificationPath.kt \
  ../react-native-bundle-crypto/android/src/main/java/com/margelo/nitro/reactnativebundlecrypto/BundleDirectoryVerification.kt \
  ../react-native-bundle-crypto/android/src/main/java/com/margelo/nitro/reactnativebundlecrypto/BundleFileSystem.kt \
  ../react-native-bundle-crypto/android/src/test/java/com/margelo/nitro/reactnativebundlecrypto/JvmBundleFileSystem.kt \
  tests/kotlin/BundleVerificationPathTest.kt \
  -include-runtime -d /tmp/bundle-verification-path-tests.jar
java -jar /tmp/bundle-verification-path-tests.jar

gson="$(mktemp -d)/gson.jar"
curl --fail --silent --show-error --location --retry 3 \
  https://repo.maven.apache.org/maven2/com/google/code/gson/gson/2.13.2/gson-2.13.2.jar \
  -o "$gson"
echo "dd0ce1b55a3ed2080cb70f9c655850cda86c206862310009dcb5e5c95265a5e0  $gson" | shasum -a 256 -c -
kotlinc -cp "$gson" android/src/main/java/com/margelo/nitro/reactnativebundleupdate/BundleBsPatch.kt \
  android/src/main/java/com/margelo/nitro/reactnativebundleupdate/BundleDiffReconstruction.kt \
  ../react-native-bundle-crypto/android/src/main/java/com/margelo/nitro/reactnativebundlecrypto/BundleFileSystem.kt \
  ../react-native-bundle-crypto/android/src/test/java/com/margelo/nitro/reactnativebundlecrypto/JvmBundleFileSystem.kt \
  tests/kotlin/BundleDiffReconstructionTest.kt \
  -include-runtime -d /tmp/bundle-diff-reconstruction-tests.jar
java -cp "/tmp/bundle-diff-reconstruction-tests.jar:$gson" com.margelo.nitro.reactnativebundleupdate.BundleDiffReconstructionTestKt
rm -f "$gson"
```

Swift and Kotlin tests compile and execute the shipping policy sources. They
assert allow/reject results for legacy and marked bundles, both migration
ledgers, interrupted migrations, resets, unknown schemas, and ledger changes
between evaluations. They also check the keys passed to the ledger reader and
that marked bundles need no ledger read. Kotlin additionally verifies that a
ledger read error propagates rather than allowing an unmarked bundle.

These are policy unit tests with an in-memory ledger reader. They do not execute
`BundleUpdateStore` / `BundleUpdateStoreAndroid`, a native runtime reload, the
process-wide bundle cache, metadata file filtering, or a signed-OTA install.
Calling the policy repeatedly is not a test of the production bundle cache.
The old Node source-text assertions have been removed; matching a signature or
call in source text cannot demonstrate that it compiles or executes correctly.

`BundleVerificationPathTest` compiles the shipping `BundleVerificationPath.kt`
helpers and the shared crypto directory verifier. It covers managed-root
admission, bundle-relative keys for subtree and parent-alias paths, manifest
completeness, control file exemptions, and symlink rejection. The JVM fixtures
supply a local filesystem and hash callback. Host and device checks exercise
the Android adapter and real filesystem integration.

Before native release, verify startup/install rejection and cached revalidation
through the real iOS/Android bundle-update entry points. Compile legacy native
call sites to verify source compatibility. These remain host/device checks,
not coverage claimed by the policy unit suites above.

## Rollout

Merge and publish a new bundle-update package first. Then update app-monorepo's
dependency/lockfiles and remove its `@onekeyfe+react-native-bundle-update` patch
in the same change. Keep the signed `storageSchemaVersion` metadata emitted by
app-monorepo. Do not remove the existing patch while still depending on 3.0.95.
