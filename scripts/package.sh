#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

mkdir -p dist
work=$(mktemp -d dist/build.XXXXXXXX)
trap 'rm -rf -- "$work"' EXIT

go mod download
cp README.md API.md "$work/"
cp "$(go env GOROOT)/LICENSE" "$work/Go-LICENSE.txt"
cp "$(go list -m -f '{{.Dir}}' github.com/gorilla/websocket)/LICENSE" "$work/WebSocket-LICENSE.txt"
chmod 644 "$work"/*.md "$work"/*.txt

for target in windows-amd64 linux-amd64 darwin-arm64; do
    binary=share-video
    if [[ $target == windows-* ]]; then
        binary+=.exe
    fi
    echo "Building $target"
    CGO_ENABLED=0 GOOS="${target%-*}" GOARCH="${target#*-}" \
        go build -trimpath -ldflags="-s -w" -o "$work/$binary" .
    archive="SHARE_VIDEO-$target.zip"
    (
        cd "$work"
        chmod 755 "$binary"
        zip -q "$archive" "$binary" README.md API.md Go-LICENSE.txt WebSocket-LICENSE.txt
        unzip -tq "$archive"
        sha256sum "$archive" >> SHA256SUMS
    )
done

mv "$work"/*.zip "$work/SHA256SUMS" dist/
