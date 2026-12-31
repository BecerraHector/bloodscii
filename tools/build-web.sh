#!/bin/sh
# Builds the web page into dist/. Needs Blood, Clang and wasm-ld (package lld).
set -eu
cd "$(dirname "$0")/.."
rm -rf dist
mkdir dist
cp web/* examples/skull.gif LICENSE dist/
blood build bloodscii.web.root --cdylib --target wasm32-unknown-unknown -o dist/bloodscii.wasm
chmod 644 dist/bloodscii.wasm
