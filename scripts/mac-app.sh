#!/bin/sh
# Builds helm as a Mac app (apps/macos) into dist/helm.app: a window of its own
# onto the helm already running, with a Dock icon. Optional; helm needs none of
# it. Needs Xcode's command line tools (swiftc).
#
#   scripts/mac-app.sh            build dist/helm.app
#   scripts/mac-app.sh install    build, and copy it to ~/Applications
#
# The app finds helm by running `deno task open --print` in a helm checkout,
# by default the primary one (where the running helm is served from, with its
# helm.config.json); HELM_DIR names another.
set -eu

here=$(cd "$(dirname "$0")/.." && pwd)
common=$(git -C "$here" rev-parse --path-format=absolute --git-common-dir)
project=${HELM_DIR:-$(dirname "$common")}
deno=$(command -v deno || echo "$HOME/.deno/bin/deno")
app="$here/dist/helm.app"

rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
swiftc -O -parse-as-library -o "$app/Contents/MacOS/helm" \
  "$here/apps/macos/helm.swift" "$here/apps/macos/quit-guard.swift"

# The icon, drawn from the page's own at every size the Dock asks for.
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
qlmanage -t -s 1024 -o "$work" "$here/src/web/favicon.svg" >/dev/null 2>&1 || true
source="$work/favicon.svg.png"
[ -f "$source" ] || source="$here/src/web/apple-touch-icon.png"
mkdir "$work/helm.iconset"
for size in 16 32 128 256 512; do
  sips -z $size $size "$source" --out "$work/helm.iconset/icon_${size}x${size}.png" >/dev/null
  double=$((size * 2))
  sips -z $double $double "$source" --out "$work/helm.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns -o "$app/Contents/Resources/helm.icns" "$work/helm.iconset"

cat >"$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>helm</string>
  <key>CFBundleDisplayName</key><string>helm</string>
  <key>CFBundleIdentifier</key><string>dev.helm.app</string>
  <key>CFBundleExecutable</key><string>helm</string>
  <key>CFBundleIconFile</key><string>helm</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key>
  <dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>HelmProjectDir</key><string>$project</string>
  <key>HelmDeno</key><string>$deno</string>
</dict>
</plist>
PLIST

codesign --force --sign - "$app" >/dev/null
echo "Built $app (finds helm in $project)"

if [ "${1:-}" = install ]; then
  mkdir -p "$HOME/Applications"
  rm -rf "$HOME/Applications/helm.app"
  cp -R "$app" "$HOME/Applications/helm.app"
  echo "Installed $HOME/Applications/helm.app"
fi
