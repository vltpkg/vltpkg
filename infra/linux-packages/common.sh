# Sourced by deb/build.sh and rpm/build.sh: what both packages share.
#
# Both install the files of the vlt npm tarball (infra/cli) into
# /usr/lib/vlt, link each bin into /usr/bin, and depend on the
# distribution's nodejs. Not /usr/lib/node_modules: vlt would take that
# layout for an npm install and update itself with npm, over files dpkg or
# rpm own. /usr/lib/vlt/install-receipt.json says which package manager
# installed it. Needs jq.

# Unpack <vlt-x.y.z.tgz> into <dir> and set:
#   manifest    its package.json
#   version     the npm version
#   pkg_version the version both formats sort right: 1.0.0~rc.1 < 1.0.0
#   node_min    x.y.z from engines.node `>=x.y.z`
#   bins        the names in its `bin`
read_tarball() {
  local tarball="$1" dir="$2" node_range
  tar -xzf "$tarball" -C "$dir"
  manifest="$dir/package/package.json"
  version="$(jq -r .version "$manifest")"
  pkg_version="${version/-/\~}"
  node_range="$(jq -r .engines.node "$manifest")"
  if [[ ! "$node_range" =~ ^\>=([0-9]+\.[0-9]+\.[0-9]+)$ ]]; then
    echo "unsupported engines.node in $manifest: $node_range" >&2
    exit 1
  fi
  node_min="${BASH_REMATCH[1]}"
  mapfile -t bins < <(jq -r '.bin | keys[]' "$manifest")
}

# Lay out the installed files under <root>, for package manager <method>
# (apt or dnf, the receipt's method)
stage() {
  local root="$1" method="$2" bin target
  install -d -m 755 "$root/usr/lib/vlt" "$root/usr/bin"
  cp -R "$(dirname "$manifest")/." "$root/usr/lib/vlt/"
  find "$root/usr/lib/vlt" -type d -exec chmod 755 {} +
  find "$root/usr/lib/vlt" -type f -exec chmod 644 {} +
  for bin in "${bins[@]}"; do
    target="$(jq -r --arg b "$bin" '.bin[$b]' "$manifest")"
    target="${target#./}"
    chmod 755 "$root/usr/lib/vlt/$target"
    ln -s "../lib/vlt/$target" "$root/usr/bin/$bin"
  done
  jq -n \
    --arg method "$method" \
    --arg version "$version" \
    --args '{
      receiptVersion: 1,
      method: $method,
      binDir: "/usr/bin",
      version: $version,
      binaries: $ARGS.positional
    }' "${bins[@]}" > "$root/usr/lib/vlt/install-receipt.json"
  chmod 644 "$root/usr/lib/vlt/install-receipt.json"
}
