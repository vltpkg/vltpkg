#!/usr/bin/env bash
# Signs packages built by rpm/build.sh, adds them to the dnf repository in
# <dir>, then writes and signs its metadata:
#
#   rpm/repo.sh <dir> <vlt-x.y.z-1.noarch.rpm>...
#
# <dir> holds every package published so far (empty for a new repository)
# and is served as $VLT_REPO_URL/rpm (https://pkg.vlt.io/rpm by default).
# Signs with the GPG key whose fingerprint is in $VLT_SIGNING_KEY, from the
# keyring in $GNUPGHOME. Needs createrepo_c, rpmsign and gpg.
#
# Packages are never replaced: a version already in <dir> keeps the package
# published first (a rebuild has new timestamps, and a new signature).
# createrepo_c names the other metadata files by their hash, so only these
# change from one run to the next:
#
#   vlt.repo, repodata/{repomd.xml,repomd.xml.asc}

set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "usage: $0 <dir> <vlt-x.y.z-1.noarch.rpm>..." >&2
  exit 2
fi
: "${VLT_SIGNING_KEY:?set VLT_SIGNING_KEY to the fingerprint of the signing key}"
url="${VLT_REPO_URL:-https://pkg.vlt.io}"

dir="$1"
shift
mkdir -p "$dir"
dir="$(realpath "$dir")"

for pkg in "$@"; do
  dest="$dir/$(basename "$pkg")"
  if [[ -e "$dest" ]]; then
    echo "keeping $dest, already in the repository" >&2
    continue
  fi
  cp "$pkg" "$dest"
  rpmsign --addsign \
    --define "_gpg_name $VLT_SIGNING_KEY" \
    --define "_gpg_digest_algo sha512" \
    "$dest"
done

createrepo_c --update "$dir"
gpg --batch --yes --local-user "$VLT_SIGNING_KEY" --digest-algo SHA512 \
  --armor --detach-sign -o "$dir/repodata/repomd.xml.asc" \
  "$dir/repodata/repomd.xml"

cat > "$dir/vlt.repo" <<REPO
[vlt]
name=vlt
baseurl=$url/rpm
enabled=1
gpgcheck=1
repo_gpgcheck=1
gpgkey=$url/vlt.asc
REPO
