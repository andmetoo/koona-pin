#!/bin/sh
# Xcode Cloud, after the clone (docs/xcode-cloud.md): what the iPhone App Store build has on a Mac with
# `bun run build:ios`. Bun (.bun-version), then scripts/xcode-cloud.mjs prepare: the workflow's
# variables and the build number checked, the version, build number and team written into the project, .env for
# build.rs and Tauri's options for the «Build Rust Code» phase. Then Rust (rust-toolchain.toml with
# aarch64-apple-ios and llvm-tools), the packages and the web build (Tauri's beforeBuildCommand).
# Runs only in Xcode Cloud. Never prints the workflow's variables (no `set -x`, no `env`).
set -eu
if [ "${CI_XCODE_CLOUD:-}" != "TRUE" ] || [ -z "${CI_PRIMARY_REPOSITORY_PATH:-}" ]; then
  echo "ci_post_clone: not in Xcode Cloud; nothing to do" >&2
  exit 0
fi
. "$(cd "$(dirname "$0")" && pwd)/tools.sh"
cd "$CI_PRIMARY_REPOSITORY_PATH"
install_bun
bun scripts/xcode-cloud.mjs prepare
install_rust
bun install --frozen-lockfile
bun run build
