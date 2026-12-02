#!/usr/bin/env bash
# Adds packages built by build.sh to the apt and dnf repository in <repo>,
# then writes and signs the repository's metadata:
#
#   repo.sh <repo> <package.deb|package.rpm>...
#
# <repo> holds every package published so far (an empty directory for a new
# repository). Signs with the GPG key whose fingerprint is in
# $VLT_SIGNING_KEY, from the keyring in $GNUPGHOME. $VLT_REPO_URL is where
# <repo> is served, https://pkg.vlt.io by default. Needs apt-ftparchive,
# createrepo_c, rpmsign and gpg.
#
# Packages and index files are never changed once written; index files are
# also reachable by their hash (apt's by-hash, createrepo_c's hashed file
# names). Only these files change from one run to the next:
#
#   vlt.asc, rpm/vlt.repo
#   deb/dists/stable/{InRelease,Release,Release.gpg}
#   rpm/repodata/{repomd.xml,repomd.xml.asc}

set -euo pipefail

if [[ $# -lt 2 ]]; then
  echo "usage: $0 <repo> <package.deb|package.rpm>..." >&2
  exit 2
fi
: "${VLT_SIGNING_KEY:?set VLT_SIGNING_KEY to the fingerprint of the signing key}"
url="${VLT_REPO_URL:-https://pkg.vlt.io}"

repo="$1"
shift
# apt-ftparchive skips a tree whose index directory is missing
mkdir -p "$repo/deb/pool/main/v/vlt" "$repo/deb/dists/stable/main/binary-all" \
  "$repo/rpm"
repo="$(realpath "$repo")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

gpg_sign=(gpg --batch --yes --local-user "$VLT_SIGNING_KEY" --digest-algo SHA512)

# A version already in the repository keeps the package published first: a
# rebuild differs in timestamps, and its signature in every run.
for pkg in "$@"; do
  case "$pkg" in
    *.deb) dest="$repo/deb/pool/main/v/vlt/$(basename "$pkg")" ;;
    *.rpm) dest="$repo/rpm/$(basename "$pkg")" ;;
    *)
      echo "not a .deb or .rpm: $pkg" >&2
      exit 1
      ;;
  esac
  if [[ -e "$dest" ]]; then
    echo "keeping $dest, already in the repository" >&2
    continue
  fi
  cp "$pkg" "$dest"
  if [[ "$dest" == *.rpm ]]; then
    rpmsign --addsign \
      --define "_gpg_name $VLT_SIGNING_KEY" \
      --define "_gpg_digest_algo sha512" \
      "$dest"
  fi
done

gpg --batch --yes --armor --export "$VLT_SIGNING_KEY" > "$repo/vlt.asc"

# apt
cat > "$work/apt-ftparchive.conf" <<EOF
Dir { ArchiveDir "."; CacheDir "$work"; };
Default { Packages::Compress ". gzip"; };
TreeDefault {
  Directory "pool/\$(SECTION)";
  Packages "\$(DIST)/\$(SECTION)/binary-\$(ARCH)/Packages";
  Contents " ";
};
Tree "dists/stable" { Sections "main"; Architectures "all"; };
EOF
(
  cd "$repo/deb"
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
)
mv "$work/Release" "$repo/deb/dists/stable/Release"
"${gpg_sign[@]}" --clearsign \
  -o "$repo/deb/dists/stable/InRelease" "$repo/deb/dists/stable/Release"
"${gpg_sign[@]}" --armor --detach-sign \
  -o "$repo/deb/dists/stable/Release.gpg" "$repo/deb/dists/stable/Release"

# dnf
createrepo_c --update "$repo/rpm"
"${gpg_sign[@]}" --armor --detach-sign \
  -o "$repo/rpm/repodata/repomd.xml.asc" "$repo/rpm/repodata/repomd.xml"
cat > "$repo/rpm/vlt.repo" <<EOF
[vlt]
name=vlt
baseurl=$url/rpm
enabled=1
gpgcheck=1
repo_gpgcheck=1
gpgkey=$url/vlt.asc
EOF
