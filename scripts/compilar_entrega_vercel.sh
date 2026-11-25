#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# El APK y Windows se comprueban contra esta misma copia durante la preparación.
test -f release-native/ui/index.html
npm --prefix ui run build
rm -r -- ui/dist
cp -R -- release-native/ui ui/dist
node ui/scripts/compilar_visor_publico.mjs
export CUTGC_VERCEL_RELEASE_DIR=release-native
node scripts/preparar_vercel.mjs
