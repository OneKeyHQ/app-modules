#!/usr/bin/env bash
set -euo pipefail
export PATH="$HOME/.local/bin:$HOME/.local/share/x86sim-dev/swift/usr/bin:$PATH"
cd "$HOME/src/example/react-native/ios"
case "$1" in
  pods)
    "$HOME/sim" tool pod install
    ruby=$(find "$HOME/.local/share" -path '*/cocoapods/ruby/bin/ruby' -print -quit)
    export GEM_HOME="${ruby%/ruby/bin/ruby}/gems"
    export GEM_PATH="$GEM_HOME"
    "$ruby" "$HOME/src/.github/linux-xctest/schemes.rb"
    ;;
  build)
    "$HOME/sim" tool xcodebuild build-for-testing -workspace example.xcworkspace \
      -scheme "Linux-$2" -destination 'generic/platform=iOS Simulator' \
      -derivedDataPath "$HOME/build" -jobs 4 CODE_SIGNING_ALLOWED=NO \
      COMPILER_INDEX_STORE_ENABLE=NO ONLY_ACTIVE_ARCH=YES ARCHS=arm64 \
      DEBUG_INFORMATION_FORMAT=dwarf IPHONEOS_DEPLOYMENT_TARGET=16.4 \
      'OTHER_LDFLAGS=$(inherited) -lc++'
    find "$HOME/build/Build/Products" -name '*.xctest' -print
    runfile=$(find "$HOME/build/Build/Products" -name "Linux-$2*.xctestrun" -print -quit)
    test -s "$runfile"
    echo "$runfile" > "$HOME/$2.run"
    ;;
  test)
    "$HOME/sim" test trial --xctestrun "$(cat "$HOME/$2.run")" --junit "$HOME/$2.xml"
    python3 "$HOME/src/.github/linux-xctest/check.py" "$2"
    ;;
  *) exit 2 ;;
esac
