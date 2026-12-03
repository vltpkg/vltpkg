# Linux packages

Builds vlt as a Debian package and a Fedora package, and the signed
apt and dnf repository served at https://pkg.vlt.io. Both packages
install into `/usr/lib/vlt` and depend on the distribution's `nodejs`;
`common.sh` lays out the files they share.

| Format | Build                                               | Repository                                      |
| ------ | --------------------------------------------------- | ----------------------------------------------- |
| deb    | `deb/build.sh <vlt-x.y.z.tgz> <outdir>`             | `deb/repo.sh <dir> <debs>...`, served at `/deb` |
| rpm    | `rpm/build.sh <vlt-x.y.z.tgz> <outdir>`, `vlt.spec` | `rpm/repo.sh <dir> <rpms>...`, served at `/rpm` |

The build scripts take the npm tarball of `infra/cli`. The repository
scripts add packages to a directory holding everything published so
far and sign its metadata with the GPG key whose fingerprint is in
`VLT_SIGNING_KEY`. `vlt.asc`, the public key, sits next to both
directories.

`index.sh <repo>` writes an `index.html` listing into every directory,
so the repository can be browsed.

`publish.sh <repo> <bucket>` uploads both, and `vlt.asc`, to the S3
bucket behind https://pkg.vlt.io, in an order that is safe for clients
reading it meanwhile. The release workflow builds, signs and publishes
after each npm publish.

On Ubuntu, `sudo apt-get install apt-utils rpm createrepo-c jq`
provides the tools.
