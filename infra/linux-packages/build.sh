#!/usr/bin/env bash
# Builds the Debian and Fedora packages of vlt from the npm tarball of the
# `vlt` package (infra/cli):
#
#   build.sh <vlt-x.y.z.tgz> <outdir>
#
# writes <outdir>/vlt_<version>_all.deb and <outdir>/vlt-<version>-1.noarch.rpm.
# Needs dpkg-deb, rpmbuild and jq.
#
# Both install the tarball's files into /usr/lib/vlt, link each bin into
# /usr/bin, and depend on the distribution's nodejs. Not /usr/lib/node_modules:
# vlt would take that layout for an npm install and update itself with npm,
# over files dpkg or rpm own. /usr/lib/vlt/install-receipt.json says which
# package manager installed it.

set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "usage: $0 <vlt-x.y.z.tgz> <outdir>" >&2
  exit 2
fi

here="$(cd "$(dirname "$0")" && pwd)"
tarball="$(realpath "$1")"
mkdir -p "$2"
out="$(realpath "$2")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

tar -xzf "$tarball" -C "$work"
manifest="$work/package/package.json"
version="$(jq -r .version "$manifest")"
node_range="$(jq -r .engines.node "$manifest")"
mapfile -t bins < <(jq -r '.bin | keys[]' "$manifest")

# both formats sort `~` before anything, so 1.0.0~rc.1 < 1.0.0
pkg_version="${version/-/\~}"

# engines.node is `>=x.y.z`; the packages say the same
if [[ ! "$node_range" =~ ^\>=([0-9]+\.[0-9]+\.[0-9]+)$ ]]; then
  echo "unsupported engines.node in $manifest: $node_range" >&2
  exit 1
fi
node_min="${BASH_REMATCH[1]}"

# Lay out the installed files under $1, for package manager $2
stage() {
  local root="$1" method="$2"
  install -d -m 755 "$root/usr/lib/vlt" "$root/usr/bin"
  cp -R "$work/package/." "$root/usr/lib/vlt/"
  find "$root/usr/lib/vlt" -type d -exec chmod 755 {} +
  find "$root/usr/lib/vlt" -type f -exec chmod 644 {} +
  local bin target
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

# Debian
deb_root="$work/deb"
stage "$deb_root" apt
install -d -m 755 "$deb_root/DEBIAN"
cat > "$deb_root/DEBIAN/control" <<EOF
Package: vlt
Version: $pkg_version
Architecture: all
Maintainer: vlt technology inc. <support@vlt.sh>
Installed-Size: $(du -sk "$deb_root/usr" | cut -f1)
Depends: nodejs (>= $node_min)
Section: devel
Priority: optional
Homepage: https://vlt.sh
Description: The vlt package manager
 vlt installs, runs and publishes JavaScript packages.
EOF
dpkg-deb --root-owner-group -Zxz --build "$deb_root" \
  "$out/vlt_${pkg_version}_all.deb"

# Fedora
rpm_root="$work/rpm"
stage "$rpm_root" dnf
{
  echo /usr/lib/vlt
  for bin in "${bins[@]}"; do echo "/usr/bin/$bin"; done
} > "$work/files"
rpmbuild -bb "$here/vlt.spec" \
  --define "_topdir $work/rpmbuild" \
  --define "_rpmdir $out" \
  --define "_rpmfilename %{NAME}-%{VERSION}-%{RELEASE}.%{ARCH}.rpm" \
  --define "vlt_version $pkg_version" \
  --define "vlt_node_min $node_min" \
  --define "vlt_root $rpm_root" \
  --define "vlt_files $work/files"
