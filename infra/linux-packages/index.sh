#!/usr/bin/env bash
# Writes an index.html into every directory of the repository in <repo>,
# listing its directories and files, so https://pkg.vlt.io can be browsed:
#
#   index.sh <repo>
#
# CloudFront serves <dir>/index.html for a request to <dir>/.

set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "usage: $0 <repo>" >&2
  exit 2
fi
repo="$(realpath "$1")"
shopt -s nullglob

html() {
  local s="$1"
  s="${s//&/&amp;}"
  s="${s//</&lt;}"
  s="${s//>/&gt;}"
  s="${s//\"/&quot;}"
  printf '%s' "$s"
}

# Writes the index of <dir>, which is served as <path>
index() {
  local dir="$1" path="$2" entry name
  cat <<EOF
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>pkg.vlt.io$(html "$path")</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 14px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; margin: 2rem; }
  table { border-collapse: collapse; }
  td { padding: 0 2rem 0 0; white-space: nowrap; }
  td.size { text-align: right; }
  a { text-underline-offset: 0.25em; }
</style>
<h1>pkg.vlt.io$(html "$path")</h1>
EOF
  if [[ "$path" == / ]]; then
    echo '<p>The apt and dnf repository of the vlt CLI: <a href="https://docs.vlt.io/client">installing vlt</a>.</p>'
  fi
  echo '<table>'
  if [[ "$path" != / ]]; then
    echo '<tr><td><a href="../">../</a></td><td></td></tr>'
  fi
  for entry in "$dir"/*/; do
    name="$(html "$(basename "$entry")")"
    echo "<tr><td><a href=\"$name/\">$name/</a></td><td></td></tr>"
  done
  for entry in "$dir"/*; do
    [[ -f "$entry" ]] || continue
    name="$(basename "$entry")"
    [[ "$name" == index.html ]] && continue
    name="$(html "$name")"
    echo "<tr><td><a href=\"$name\">$name</a></td><td class=\"size\">$(size "$entry")</td></tr>"
  done
  echo '</table>'
}

# The size of file <file> for people: 1.3 MB, 654 B
size() {
  local bytes
  bytes="$(stat -c %s "$1")"
  if ((bytes >= 1000000)); then
    printf '%d.%d MB' $((bytes / 1000000)) $((bytes % 1000000 / 100000))
  elif ((bytes >= 1000)); then
    printf '%d.%d kB' $((bytes / 1000)) $((bytes % 1000 / 100))
  else
    printf '%d B' "$bytes"
  fi
}

while IFS= read -r -d '' dir; do
  path="${dir#"$repo"}/"
  index "$dir" "$path" > "$dir/index.html"
done < <(find "$repo" -type d -print0)
