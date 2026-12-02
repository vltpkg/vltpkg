#!/usr/bin/env bash
# Installs vlt from the repository mounted at /repo, in a Debian or Ubuntu
# container, the way the install instructions do:
#
#   apt.sh <version> [nodesource|refused]
#
# nodesource: add NodeSource first, for a distribution whose nodejs is too old.
# refused: check apt refuses vlt against the distribution's nodejs instead.

set -euo pipefail

version="$1"
mode="${2:-}"
export DEBIAN_FRONTEND=noninteractive

apt-get update -qq
apt-get install -y -qq ca-certificates curl >/dev/null

if [[ "$mode" == nodesource ]]; then
  curl -fsSL https://deb.nodesource.com/setup_lts.x | bash - >/dev/null
fi

install -d -m 755 /etc/apt/keyrings
cp /repo/vlt.asc /etc/apt/keyrings/vlt.asc
echo "deb [signed-by=/etc/apt/keyrings/vlt.asc] file:/repo/deb stable main" \
  > /etc/apt/sources.list.d/vlt.list
apt-get update -qq

if [[ "$mode" == refused ]]; then
  if apt-get install -y -qq vlt > /tmp/install.log 2>&1; then
    echo "apt installed vlt against $(node --version)" >&2
    exit 1
  fi
  # apt 2: "Depends: nodejs (>= …", apt 3: "Depends nodejs (>= …"
  if ! grep -E 'Depends:? nodejs \(>= ' /tmp/install.log; then
    cat /tmp/install.log >&2
    exit 1
  fi
  exit 0
fi

apt-get install -y -qq vlt >/dev/null
source "$(dirname "$0")/installed.sh"
check_installed "$version" apt

apt-get remove -y -qq vlt >/dev/null
check_removed
