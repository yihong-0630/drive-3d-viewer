#!/bin/sh
# Packages the extension for Chrome and Firefox/Zen into dist/.
set -e
cd "$(dirname "$0")"
rm -rf dist && mkdir -p dist
FILES="manifest.json content.js content.css popup.html popup.css popup.js viewer.html viewer.css viewer.js thumb.html thumb.js core.js threemf.js icons vendor"
zip -qr -X dist/drive-3d-viewer-chrome.zip $FILES
cp dist/drive-3d-viewer-chrome.zip dist/drive-3d-viewer-firefox.xpi
echo "Built:"; ls -la dist
