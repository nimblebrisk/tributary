#!/bin/bash
# Installs the app from a .dmg the way a person would, then checks its signature and that it works.
# Usage: scripts/check-mac.sh <file.dmg> <picture.png>
set -euo pipefail
hdiutil attach -quiet -mountpoint /tmp/tributary "$1"
cp -R /tmp/tributary/Tributary.app /Applications/
hdiutil detach -quiet /tmp/tributary
codesign --verify --deep --strict /Applications/Tributary.app
echo "Works on: $(lipo -archs /Applications/Tributary.app/Contents/MacOS/Tributary). This Mac: $(uname -m)."
node "$(dirname "$0")/check-package.mjs" /Applications/Tributary.app/Contents/MacOS/Tributary "$2"
