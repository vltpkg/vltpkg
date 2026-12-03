#!/usr/bin/env bash
# Adds packages built by deb/build.sh to the apt repository in <dir>, then
# writes and signs its metadata:
#
#   deb/repo.sh <dir> <vlt_x.y.z_all.deb>...
#
# <dir> holds every package published so far (empty for a new repository)
# and is served as https://pkg.vlt.io/deb. Signs with the GPG key whose
# fingerprint is in $VLT_SIGNING_KEY, from the keyring in $GNUPGHOME. Needs
# apt-ftparchive (apt-utils) and gpg.
#
# Packages are never replaced: a version already in <dir> keeps the package
# published first. Index files are also written under their hash (by-hash),
# so only these change from one run to the next:
#
#   dists/stable/{InRelease,Release,Release.gpg}
#   dists/stable/main/binary-all/{Packages,Packages.gz}

set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "usage: $0 <dir> <vlt_x.y.z_all.deb>..." >&2
  exit 2
fi
: "${VLT_SIGNING_KEY:?set VLT_SIGNING_KEY to the fingerprint of the signing key}"

dir="$1"
shift
# apt-ftparchive skips a tree whose index directory is missing
mkdir -p "$dir/pool/main/v/vlt" "$dir/dists/stable/main/binary-all"
dir="$(realpath "$dir")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

for pkg in "$@"; do
  dest="$dir/pool/main/v/vlt/$(basename "$pkg")"
  if [[ -e "$dest" ]]; then
    echo "keeping $dest, already in the repository" >&2
  else
    cp "$pkg" "$dest"
  fi
done

cat > "$work/apt-ftparchive.conf" <<CONF
Dir { ArchiveDir "."; CacheDir "$work"; };
Default { Packages::Compress ". gzip"; };
TreeDefault {
  Directory "pool/\$(SECTION)";
  Packages "\$(DIST)/\$(SECTION)/binary-\$(ARCH)/Packages";
  Contents " ";
};
Tree "dists/stable" { Sections "main"; Architectures "all"; };
CONF
cd "$dir"
apt-ftparchive generate "$work/apt-ftparchive.conf"
apt-ftparchive \
  -o APT::FTPArchive::DoByHash=true \
  -o APT::FTPArchive::Release::Origin=vlt \
  -o APT::FTPArchive::Release::Label=vlt \
  -o APT::FTPArchive::Release::Suite=stable \
  -o APT::FTPArchive::Release::Codename=stable \
  -o APT::FTPArchive::Release::Components=main \
  -o APT::FTPArchive::Release::Architectures=all \
  release dists/stable > "$work/Release"
mv "$work/Release" dists/stable/Release

sign=(gpg --batch --yes --local-user "$VLT_SIGNING_KEY" --digest-algo SHA512)
"${sign[@]}" --clearsign -o dists/stable/InRelease dists/stable/Release
"${sign[@]}" --armor --detach-sign -o dists/stable/Release.gpg \
  dists/stable/Release
