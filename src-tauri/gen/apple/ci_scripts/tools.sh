# Helpers of the Xcode Cloud hooks, sourced by them (docs/xcode-cloud.md): Bun and Rust in the home
# folder, where the «Build Rust Code» phase of project.yml looks for them in Xcode Cloud.

# <url> <file>, over HTTPS, retried: Xcode Cloud's name lookups fail now and then.
fetch() {
  curl --proto '=https' --tlsv1.2 -fsSL --retry 5 --retry-all-errors --retry-delay 5 -o "$2" "$1"
}

# The Bun of .bun-version, checked against the release's SHASUMS256.txt.
install_bun() {
  PATH="$HOME/.bun/bin:$PATH"
  export PATH
  want=$(cat "$CI_PRIMARY_REPOSITORY_PATH/.bun-version")
  if [ "$(bun --version 2>/dev/null || true)" = "$want" ]; then
    return 0
  fi
  case "$(uname -m)" in
    arm64) arch=aarch64 ;;
    x86_64) arch=x64 ;;
    *) echo "error: no Bun for $(uname -m)" >&2; return 1 ;;
  esac
  tmp=$(mktemp -d)
  base="https://github.com/oven-sh/bun/releases/download/bun-v$want"
  fetch "$base/bun-darwin-$arch.zip" "$tmp/bun-darwin-$arch.zip"
  fetch "$base/SHASUMS256.txt" "$tmp/SHASUMS256.txt"
  (cd "$tmp" && grep " bun-darwin-$arch.zip\$" SHASUMS256.txt | shasum -a 256 -c -s -)
  ditto -x -k "$tmp/bun-darwin-$arch.zip" "$tmp"
  mkdir -p "$HOME/.bun/bin"
  mv "$tmp/bun-darwin-$arch/bun" "$HOME/.bun/bin/bun"
  rm -rf "$tmp"
  echo "Bun $(bun --version)"
}

# rustup, checked against its .sha256, then the channel of rust-toolchain.toml with the phone's target
# and llvm-tools (swift-rs keeps the plugins' Swift entry points exported with its llvm-objcopy).
install_rust() {
  PATH="$HOME/.cargo/bin:$PATH"
  export PATH
  if ! command -v rustup >/dev/null 2>&1; then
    case "$(uname -m)" in
      arm64) arch=aarch64 ;;
      *) arch=$(uname -m) ;;
    esac
    tmp=$(mktemp -d)
    url="https://static.rust-lang.org/rustup/dist/$arch-apple-darwin/rustup-init"
    fetch "$url" "$tmp/rustup-init"
    fetch "$url.sha256" "$tmp/rustup-init.sha256"
    if [ "$(shasum -a 256 "$tmp/rustup-init" | cut -d' ' -f1)" != "$(cut -d' ' -f1 "$tmp/rustup-init.sha256")" ]; then
      echo "error: rustup-init does not match its checksum" >&2
      return 1
    fi
    chmod +x "$tmp/rustup-init"
    "$tmp/rustup-init" -y --quiet --profile minimal --default-toolchain none --no-modify-path
    rm -rf "$tmp"
  fi
  channel=$(sed -n 's/^channel *= *"\(.*\)"$/\1/p' "$CI_PRIMARY_REPOSITORY_PATH/rust-toolchain.toml")
  if [ -z "$channel" ]; then
    echo "error: rust-toolchain.toml names no channel" >&2
    return 1
  fi
  rustup toolchain install "$channel" --profile minimal --target aarch64-apple-ios --component llvm-tools
  (cd "$CI_PRIMARY_REPOSITORY_PATH" && rustc --version)
}
