#!/usr/bin/env bash
# Uploads the repository written by deb/repo.sh and rpm/repo.sh, vlt.asc,
# and the pages index.sh writes, to the S3 bucket behind https://pkg.vlt.io:
#
#   publish.sh <repo> <bucket>
#
# Nothing in the bucket is deleted or purged from the CDN. Packages and
# hash-named index files never change, so they are uploaded first and cached
# for a year. The files that change on every run are cached for 60 seconds and
# uploaded last, signatures and index roots at the very end, so a client
# reading the repository mid-upload sees the previous release or the new one.
# Needs the AWS CLI.

set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "usage: $0 <repo> <bucket>" >&2
  exit 2
fi
repo="$1"
bucket="s3://$2"

immutable='public, max-age=31536000, immutable'
mutable='public, max-age=60'

# change on every run, in upload order
changing=(
  vlt.asc
  rpm/vlt.repo
  deb/dists/stable/main/binary-all/Packages
  deb/dists/stable/main/binary-all/Packages.gz
  rpm/repodata/repomd.xml
  rpm/repodata/repomd.xml.asc
  deb/dists/stable/Release
  deb/dists/stable/Release.gpg
  deb/dists/stable/InRelease
)

excludes=(--exclude '*index.html')
for f in "${changing[@]}"; do
  excludes+=(--exclude "$f")
done

# a name here always holds the same bytes, so the size tells what is uploaded
aws s3 sync "$repo" "$bucket" --size-only --no-progress \
  --cache-control "$immutable" "${excludes[@]}"

# the directory listings, which change with what they list
aws s3 sync "$repo" "$bucket" --no-progress --exclude '*' \
  --include '*index.html' --content-type 'text/html; charset=utf-8' \
  --cache-control "$mutable"

for f in "${changing[@]}"; do
  aws s3 cp "$repo/$f" "$bucket/$f" --no-progress --cache-control "$mutable"
done
