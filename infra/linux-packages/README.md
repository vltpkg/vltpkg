# Linux packages

Builds vlt as a Debian package and a Fedora package, and the signed
apt and dnf repository served at https://pkg.vlt.io.

- `build.sh <vlt-x.y.z.tgz> <outdir>` builds `vlt_<version>_all.deb`
  and `vlt-<version>-1.noarch.rpm` from the npm tarball of
  `infra/cli`. Needs `dpkg-deb`, `rpmbuild` and `jq`.
- `repo.sh <repo> <packages>...` adds the packages to the repository
  in `<repo>` and writes its signed metadata. Needs `apt-ftparchive`,
  `createrepo_c`, `rpmsign` and `gpg`, and the signing key's
  fingerprint in `VLT_SIGNING_KEY`.

On Ubuntu, `sudo apt-get install apt-utils rpm createrepo-c` provides
the tools.
