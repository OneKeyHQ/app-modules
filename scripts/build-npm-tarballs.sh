#!/usr/bin/env bash
# Builds every public workspace package and packs it into <out-dir>.
# The package-publish build job and the /verify rehearsal both run this, after
# yarn install and scripts/prepare-preview.mjs. --pack-only skips the build of
# an already built checkout.
#
#   bash scripts/build-npm-tarballs.sh <out-dir> [--pack-only]
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
mkdir -p "$1"
out=$(cd "$1" && pwd)

if [ "${2:-}" != --pack-only ]; then
  # Pager and NativeList need the Image declarations built first.
  yarn workspaces foreach --all --no-private --topological --parallel --jobs 4 --interlaced \
    --exclude @onekeyfe/react-native-native-list --exclude @onekeyfe/react-native-pager-view run build
  yarn workspace @onekeyfe/react-native-pager-view build
  yarn workspace @onekeyfe/react-native-native-list build
fi

# npm pack runs the same prepack, prepare and postpack scripts npm publish ran.
yarn workspaces foreach --all --no-private exec npm pack --pack-destination "$out"
ls "$out"
