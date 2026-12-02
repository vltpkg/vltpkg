#!/usr/bin/env bash
# Installs vlt from the repository mounted at /repo, in a Fedora container,
# the way the install instructions do:
#
#   dnf.sh <version>
#
# The repository's vlt.repo was written with VLT_REPO_URL=file:///repo.

set -euo pipefail

version="$1"

dnf install -y -q dnf5-plugins >/dev/null
dnf config-manager addrepo --from-repofile=/repo/rpm/vlt.repo
dnf install -y -q vlt >/dev/null

# gpgcheck=1 already refused an unsigned package; check the signature
# verifies against the key dnf imported
rpm --checksig /repo/rpm/vlt-*.noarch.rpm | grep -F 'signatures OK'

source "$(dirname "$0")/installed.sh"
check_installed "$version" dnf

dnf remove -y -q vlt >/dev/null
check_removed
