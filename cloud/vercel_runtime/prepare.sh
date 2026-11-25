#!/bin/sh
set -eu
cd "$(dirname "$0")"
sha256sum -c --quiet SHA256SUMS
python3.13 -c 'import platform,sys; sys.exit((sys.version_info[:2],platform.machine()) != ((3,13),"x86_64"))'
if [ ! -f cpython.tar.gz ]; then
    python_url="$(python3.13 -c 'import json; print(json.load(open("python-runtime.json"))["url"])')"
    curl --fail --location --proto '=https' --silent --show-error --retry 2 --max-time 180 "$python_url" -o cpython.tar.gz.download
    mv cpython.tar.gz.download cpython.tar.gz
fi
python3.13 -c 'import hashlib,json; expected=json.load(open("python-runtime.json"))["sha256"]; actual=hashlib.file_digest(open("cpython.tar.gz","rb"),"sha256").hexdigest(); raise SystemExit(0 if expected == actual else "La distribución de CPython no coincide con el SHA-256 oficial.")'
mkdir -p .interprete
tar xzf cpython.tar.gz -C .interprete
./.interprete/python/bin/python3.13 -c 'import sqlite3,sys; assert sqlite3.sqlite_version_info >= (3,35); print("CPython",sys.version.split()[0],"SQLite",sqlite3.sqlite_version)'
./.interprete/python/bin/python3.13 -m venv --clear --without-pip .venv
if [ ! -d wheels ]; then
    # Sólo en un artefacto de fuentes. Un fallo de descarga no deja una carpeta de ruedas a medias.
    wheel_tmp="$(mktemp -d .wheels-XXXXXXXX)"
    trap 'rm -rf "$wheel_tmp"' EXIT
    ./.interprete/python/bin/python3.13 -m pip --disable-pip-version-check download --only-binary=:all: --no-deps -r cloud/requirements.lock.txt -d "$wheel_tmp"
    mv "$wheel_tmp" wheels
    trap - EXIT
fi
./.interprete/python/bin/python3.13 -m pip --python .venv/bin/python --disable-pip-version-check install --no-index --only-binary=:all: --find-links=./wheels -r cloud/requirements.lock.txt
./.interprete/python/bin/python3.13 -m pip --python .venv/bin/python check
./.venv/bin/python -c 'import gunicorn, flask, PIL, cryptography, sqlite3, firebase_admin; from cloud.vercel_runtime.wsgi import application'
