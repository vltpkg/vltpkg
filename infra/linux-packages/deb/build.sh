#!/usr/bin/env bash
# Builds the Debian package of vlt from the npm tarball of infra/cli:
#
#   deb/build.sh <vlt-x.y.z.tgz> <outdir>
#
# writes <outdir>/vlt_<version>_all.deb. Needs dpkg-deb and jq.

set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "usage: $0 <vlt-x.y.z.tgz> <outdir>" >&2
  exit 2
fi

source "$(dirname "$0")/../common.sh"
mkdir -p "$2"
out="$(realpath "$2")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

read_tarball "$1" "$work"
root="$work/root"
stage "$root" apt

install -d -m 755 "$root/DEBIAN"
cat > "$root/DEBIAN/control" <<CONTROL
Package: vlt
Version: $pkg_version
Architecture: all
Maintainer: vlt technology inc. <support@vlt.sh>
Installed-Size: $(du -sk "$root/usr" | cut -f1)
Depends: nodejs (>= $node_min)
Section: devel
Priority: optional
Homepage: https://vlt.sh
Description: The vlt package manager
 vlt installs, runs and publishes JavaScript packages.
CONTROL
dpkg-deb --root-owner-group -Zxz --build "$root" \
  "$out/vlt_${pkg_version}_all.deb"
