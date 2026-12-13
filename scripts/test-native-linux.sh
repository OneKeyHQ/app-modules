#!/usr/bin/env bash
set -euo pipefail

run_swift_suite() {
  local package=$1 minimum=$2 name=$3
  local log="$RUNNER_TEMP/$name.log"
  swift test --package-path "$package" --scratch-path "$RUNNER_TEMP/swift-$name" 2>&1 | tee "$log"
  # Swift Testing also prints a separate zero-test summary for XCTest packages.
  awk -v minimum="$minimum" '
    /Test Suite .All tests. passed/ { passed = 1 }
    passed && /Executed [0-9]+ tests?, with 0 failures/ && $2 >= minimum { found = 1 }
    END { exit !found }
  ' "$log" || { echo "Expected at least $minimum passing XCTest cases in $package" >&2; exit 1; }
}

if [[ "$#" == 0 ]]; then exit 2; fi
for suite in "$@"; do
  case "$suite" in
    bundle-update) run_swift_suite native-modules/react-native-bundle-update 8 bundle-update ;;
    native-list) run_swift_suite native-views/react-native-native-list/tests/swiftpm 20 native-list ;;
    pager-view)
      pager=native-views/react-native-pager-view
      clang -std=c11 -Wall -Wextra -Werror -I "$pager/ios" "$pager/tests/c/ScrollRestorationTest.c" -o "$RUNNER_TEMP/scroll-restoration"
      "$RUNNER_TEMP/scroll-restoration"
      ;;
    native-list-jest)
      yarn workspace @onekeyfe/react-native-native-list nitrogen
      yarn workspace @onekeyfe/react-native-native-list test --ci
      node --test native-views/react-native-native-list/src/__tests__/avatar-scheduling.cjs
      ;;
    pager-view-jest) yarn workspace @onekeyfe/react-native-pager-view test --ci --runInBand ;;
    *) echo "Unexpected native test suite" >&2; exit 2 ;;
  esac
done
