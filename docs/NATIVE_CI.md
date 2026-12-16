# Native CI

On pull requests, `scripts/plan-native-ci.mjs` compares the verified merge tree to
its first parent. Inspect the `native-ci-plan` artifact, or preview the changed
paths from a checkout of your branch with
`node scripts/plan-native-ci.mjs --diff origin/main HEAD`.
Pushes to main and manual runs use `--full`.

- Documentation alone does not select a native build. This includes module
  README files and Markdown under each package's docs directory.
- Android-only Kotlin and Java changes keep Android tests and transitive
  consumers. SNI diagnostics still run on both hosts. Changes to build inputs
  such as Gradle files, manifests in package.json, and podspecs use the full plan.
- NativeList and PagerView Web and Jest changes run the corresponding Linux
  suites. Changes to isolated portable test files select their own suite.
  Changes to shared interfaces or production iOS helpers keep native coverage.
- Linux preflight runs before macOS on PRs. Its first 15 seconds also serve as
  a cancellation window for superseding pushes. Android can run in parallel.
  The required ios-xctest check rejects unexpected skips and Linux failures.

## Running the portable suites on Ubuntu

Use Node 24, Swift, and Clang. From the repository root, run any subset of
the following suites. Only the Jest suites need a Yarn install.

```bash
export RUNNER_TEMP="$(mktemp -d)"
bash scripts/test-native-linux.sh bundle-update native-list pager-view
corepack enable
yarn install --immutable
bash scripts/test-native-linux.sh native-list-jest pager-view-jest
node --test scripts/plan-native-ci.test.mjs scripts/ios-native-plan.test.mjs
```

The SwiftPM targets compile production policy code. NativeList also links the
same threshold XCTest used by the iOS target. The PagerView C test exercises
the offset calculation used in the Objective-C wrapper. NativeList Jest
generates its Nitro bindings and also runs the Node avatar scheduling tests.
UIKit, app-host video, native gesture delivery and Fabric integration still
require the iOS suites. Keep the Swift test minimums in sync with intentional
changes to the suite sizes.
