#!/usr/bin/env bash
# Builds the Fedora package of vlt from the npm tarball of infra/cli:
#
#   rpm/build.sh <vlt-x.y.z.tgz> <outdir>
#
# writes <outdir>/vlt-<version>-1.noarch.rpm, unsigned (rpm/repo.sh signs
# it). Needs rpmbuild and jq.

set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "usage: $0 <vlt-x.y.z.tgz> <outdir>" >&2
  exit 2
fi

here="$(cd "$(dirname "$0")" && pwd)"
source "$here/../common.sh"
mkdir -p "$2"
out="$(realpath "$2")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

read_tarball "$1" "$work"
root="$work/root"
stage "$root" dnf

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
  --define "vlt_root $root" \
  --define "vlt_files $work/files"
