# Checks shared by apt.sh and dnf.sh, sourced after vlt is installed.

# check_installed <version> <method>
check_installed() {
  local version="$1" method="$2" bin
  [[ "$(vlt --version)" == "$version" ]]
  for bin in vlt vlr vlx vlrx vlxl; do
    [[ -x "/usr/bin/$bin" ]]
    [[ "$(readlink -f "/usr/bin/$bin")" == "/usr/lib/vlt/$bin.js" ]]
  done
  grep -F "\"method\": \"$method\"" /usr/lib/vlt/install-receipt.json
  echo "vlt $version installed by $method with $(node --version)"
}

check_removed() {
  [[ ! -e /usr/bin/vlt && ! -e /usr/lib/vlt ]]
  echo "vlt removed"
}
