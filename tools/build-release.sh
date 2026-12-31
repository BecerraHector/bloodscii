#!/bin/sh
# Packages the terminal version for this system as dist/bloodscii-linux-ARCH.tar.gz.
set -eu
cd "$(dirname "$0")/.."

version=$(sed -n 's/^ *version: "\(.*\)".*/\1/p' package.blood)
name=bloodscii-linux-$(uname -m)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p dist "$work/bloodscii/licenses"

# "generic" avoids needing a processor with AVX2. Packed relocations would need
# glibc 2.36, which leaves out Ubuntu 22.04.
BLOOD_CPU=generic BLOOD_NO_RELR=1 blood build bloodscii.main -o "$work/bloodscii/bloodscii"

shown=$("$work/bloodscii/bloodscii" --version)
if [ "$shown" != "$version" ]; then
  echo "main.blood says '$shown', but package.blood says $version" >&2
  exit 1
fi

cp LICENSE README.md "$work/bloodscii/"
# Blood's own code ends up in the program, so its licenses go along.
toolchain=$(sed -n 's/^ *toolchain: "\(.*\)".*/\1/p' package.blood)
for file in LICENSE THIRD-PARTY-NOTICES.md UNICODE-LICENSE.txt; do
  cp "$HOME/.blood/toolchains/v$toolchain/$file" "$work/bloodscii/licenses/blood-$file"
done
tar -czf "dist/$name.tar.gz" --owner=0 --group=0 --numeric-owner -C "$work" bloodscii
echo "dist/$name.tar.gz"
