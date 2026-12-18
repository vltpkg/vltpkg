![tar](https://github.com/user-attachments/assets/a01d2d1e-1815-4888-bb2e-67094af74de0)

# @vltpkg/tar

A library for unpacking JavaScript package tarballs (gzip-compressed
or raw) into a specified folder.

**[Usage](#usage)** · **[Global store](#global-store)** ·
**[Caveats](#caveats)**

## Overview

If you are unpacking anything other than npm packages, in precisely
the way that [vlt](https://vlt.sh) does, then this is probably not
what you're looking for.

For a very complete and battle-tested generic tar implementation in
JavaScript, see [node-tar](http://npm.im/tar).

## Usage

### unpack(tarData, targetFolder)

Pass your gzip-compressed or raw uncompressed JavaScript package
tarball in a Buffer (or Uint8Array, or ArrayBuffer slice) into the
function, along with the folder you want to drop it in.

It will unpack as fast as possible.

```js
import { unpack } from '@vltpkg/tar'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

const gzipped = readFileSync('my-package.tgz')
const unzipped = gunzipSync(gzipped)

unpack(unzipped, 'node_modules/target')
```

### unpackSync(tarData, targetFolder)

Same as `unpack`, but blocking. Faster: the async writers pay a libuv
round trip per file, which costs more than the IO itself.

### unpackFileSync(file, targetFolder, offset = 0)

Read the tarball from a file on disk, skipping `offset` leading bytes,
and unpack it synchronously. The offset lets a tarball be extracted
straight out of a cache entry whose file starts with a header block.

### readEntries(tarData, options?)

The files and directories `unpack` would write, without writing
anything. Takes a gzipped, brotli (with `format: 'brotli'`) or raw
tarball and returns, in tarball order:

- `{ type: 'file', path, size, executable, body }`
- `{ type: 'directory', path }`

`path` is relative to the package root and `/`-separated (`''` for the
root itself). `body` is a view into the inflated tarball. `executable`
is the world exec bit, the one `unpack` honors. A directory is
returned only where the tarball has a header for it; the parents of a
file, which `unpack` also creates, follow from its path.

The rules are `unpack`'s: the tarball's top folder is stripped,
backslashes become `/`, `.` and `..` are resolved, entries outside the
root are skipped, as are links and every other type, pax and GNU long
names apply, headers with a bad checksum are skipped, the last of two
entries for one path wins, and a path that is both a file and a
directory throws. So do the headers tar refuses: a pax record or a
size field it can't read, a body under a directory name, and a size or
path in a global pax header. Paths that differ only by case are one
path on macOS and Windows. On Windows a leading drive letter (`c:foo`)
is relative to the current directory's drive, and outside the root on
any other drive; elsewhere it is part of the name.

`options.path` reads only that directory of the top folder, as in
`pool.unpack`. A gzip or brotli tarball is always held to the inflate
caps `unpack` uses: 1000 times its compressed size, and 2 GiB (or
`VLT_TAR_MAX_UNPACKED_BYTES`). Further limits for untrusted tarballs,
off unless set:

- `maxEntries`: tar headers of any type
- `maxPathBytes`: bytes in one file or directory path
- `maxTotalPathBytes`: bytes in all file and directory paths
- `maxExtendedHeaderBytes`: bytes in one pax or GNU long name header
- `maxUnpackedBytes`: bytes inflated, replacing the 2 GiB cap (the
  ratio cap still applies); also bounds a raw tarball

Exceeding one throws an error whose `cause` is
`{ code: 'ETARLIMIT', name, found, max }`, `name` being the option.
`found` is left out when a gzip or brotli tarball inflates past
`maxUnpackedBytes`, as its full size is not known.

### gitArchiveCommit(tarData)

The commit a `git archive` tarball was made from: the full sha in the
`comment` of its leading pax global header (40 hex, 64 for a sha256
repo), or `undefined` (eg an npm tarball, or not a tarball). Takes a
gzipped or raw tarball Buffer and inflates only its head, so it is
cheap on any size.

### gitArchiveSubmodules(tarData)

`true` if the tarball's root dir has a `.gitmodules` file: a
`git archive` of a repo with submodules, which it leaves out. Takes a
gzipped or raw tarball Buffer and reads all of it; `false` if it is
not a tarball.

### `class Pool`

The interface the vlt CLI extracts through. On a large enough install,
`unpack` hands tarballs to worker threads, which queue them and cap
the bytes held in memory. Otherwise, and for every other method, the
work runs on the main thread. See [Unpack workers](#unpack-workers).

#### `pool.unpack(tarData: Buffer, target: string, format?, path?, owned?) => Promise<{ manifest?, bindingGyp }>`

Unpack the supplied Buffer of data into the target folder. A worker
gets a copy, so the caller keeps its buffer. With `path`, only that
directory of the tarball's root dir, as the root (eg a package in a
`git archive` of its monorepo); throws `path not found in tarball` if
it has no entries there. Resolves with the text of the root
`package.json`, if any, and whether there is a root `binding.gyp`
file.

With `owned: true`, nothing else holds the Buffer: one that spans its
whole ArrayBuffer goes to a worker without a copy, and is empty once
the worker takes it.

#### `pool.unpackCacheEntry(file: string, target: string, format?, path?) => Promise<{ manifest?, bindingGyp }>`

Unpack the tarball inside a vlt cache entry file, whose first 4 bytes
are the big-endian length of the head before the body. On a worker the
file is read there, so the main thread never reads or copies the body.
`path` and the result as in `pool.unpack`.

#### `pool.warm(jobs: number) => Promise<void>`

Start the unpack workers for an install about to unpack `jobs`
tarballs, so they boot before the first one arrives. Starts nothing
for a small install. Never rejects.

#### `pool.close() => Promise<void>`

Terminate the unpack workers, if any were started.

#### `pool.unpackFile(file: string, target: string, offset = 0) => Promise<{ manifest?, bindingGyp }>`

Unpack a tarball read from `file`, skipping `offset` leading bytes.

#### `pool.linkFromStore(storeEntry, target, opts?) => Promise<{ how, index } | false>`

#### `pool.unpackToStore(tarData, dir) => Promise<{ index }>`

See [Global store](#global-store).

## Global store

A global store entry is a tarball exploded once into a directory, with
a sidecar index at `<entry>.json` (`StoreIndex`). Packages are then
materialized by hardlinking files, or cloning the directory, instead
of unpacking the tarball again. Publishing entries atomically
(sidecar, then rename the dir into place) is up to the caller.

The vlt CLI keeps its global store under `<cache>/store/v1`, filled by
a background process, and installs from it with the `store-linker`
config (`auto` by default, `hardlink`, `clone`, `copy`; `unpack` skips
it). `auto` links on Linux, clones on macOS where
[`cloneAvailable()`](#cloneavailable) is true, and means `unpack`
everywhere else.

### unpackToStoreSync(tarData, dir)

Explode a gzipped or raw tarball into `dir` (must not exist) and
return `{ index }`. Same parsing, path safety and modes as
`unpackSync`; package.json `bin` targets also get every exec bit, so
nothing has to chmod them later. Throws, writing nothing, without a
valid package.json.

The index has files (`[path, size, exec]`, sorted), every directory
(shortest first), `scripts` (install scripts or a root `binding.gyp`),
normalized `bins`, `name`, `version` and `manifest` (package.json as
compact JSON text, if valid; lets reify skip reading it back).

### linkFromStore(storeEntry, target, { copy, clone })

Hardlink every file of a store entry into a sibling temp dir
(package.json last), then rename it to `target`. Returns
`{ how, index }`: `how` is `'link'`, `'clone'` when the directory was
cloned, or `'copy'` when files were copied instead (see below).
Returns `false`, creating nothing, if the sidecar is missing or
invalid, the entry is not a directory, the target's parent is a
symlink, or a clone fails (see below). An entry with a missing file is
removed and `false` returned. Two index paths that collide on a
case-insensitive target (`EEXIST`) also return `false`.

`EXDEV`, `EPERM`, `EACCES` and `ENOTSUP` switch the process to copying
(read + write into a fresh file); `ENOENT` while both the source and
the target's parent exist (overlayfs cross-layer links) does the same.
`EMLINK` copies that file only. Other link errors throw. Every file is
copied with `copy: true`, or when package.json is copied after another
file was linked: a private package.json means nothing is shared. A
copy, or a link of a package with install scripts (reify copies it
before they run), touches the entry's copied marker
(`<entry>.copied`): its mtime is the last time one did.

With `clone: true` the whole entry directory is cloned copy-on-write
into the temp dir in one `clonefile(2)` call instead (see
[`cloneDir`](#clonefile)). A clone is checked against the index (the
names in every directory, since a clone holds whatever the entry
holds), and, sharing no inode with the store, marks the entry copied.
Nothing written into a clone reaches the store, so `copy` changes
nothing about it, and install scripts need no copy before they run. A
failed clone is a store miss, so the caller unpacks: on APFS,
hardlinking file by file is slower than that. Whatever it left in the
temp dir is removed. After `ENOTSUP`, `EXDEV`, `EPERM` or `EACCES`,
every later clone is a miss without trying, for the rest of the
process.

`VLT_STORE_VERIFY=1` checks the linked package.json size against the
index and removes the entry on a mismatch (debugging aid).

### clonefile

`cloneAvailable()` is true on macOS with a Node whose `node:ffi` (26.1
and later) loads: the permission model denies it without
`--allow-ffi`. That is what `cloneDir(src, dst)` calls `clonefile(2)`
through: it clones the directory `src` to `dst`, which must not exist,
and returns `true` or the errno code of the failure (`ENOTSUP`
wherever it is unavailable: another platform, no usable `node:ffi`, a
filesystem without clones, or an ffi call that throws, after which it
stays unavailable). `node:ffi` is loaded on the first call of either,
once, and its experimental warning is swallowed.

### readStoreIndex(storeEntry)

The sidecar index, or `undefined` if missing or invalid.

### storeIndexPath(storeEntry)

Sidecar path: `<storeEntry>.json`.

### Maintenance

- `storeEntryNames(root)`: integrity hex names of the entries under a
  store root (entry dir, sidecar or copied marker).
- `verifyStoreEntry(storeEntry, tarData)`: compare an entry with its
  tarball (sidecar, file list, bytes). Returns why it differs, or
  `undefined`.
- `storeEntryLinked(storeEntry, index?)`: true if any file has another
  hardlink, i.e. some `node_modules` uses it.
- `storeEntryCopied(storeEntry, index?)`: true if the entry has a
  copied marker or install scripts (copied before they run), i.e.
  nlink cannot show use.
- `storeCopiedPath(storeEntry)`, `markStoreEntryCopied(storeEntry)`:
  the copied marker, and its touch (created the first time).
- `storeEntryLastCopied(storeEntry)`: the copied marker's mtime in ms,
  else `storeEntryTime(storeEntry)`.
- `storeEntryTime(storeEntry)`: sidecar mtime in ms (dir mtime without
  one, else 0).
- `removeStoreEntry(storeEntry)`: remove the dir, then the sidecar and
  copied marker.

## Caveats

As stated above, **this is not a general purpose tar implementation**.
It does not handle symbolic links at all (those aren't allowed in
JavaScript packages). It does not respect uid/gid ownership flags. All
files are with a mode of `0o644` (or `0o666` on Windows - technically
it's `0o666` xor'ed with the system umask, so that'll often be `0o664`
on linux systems). All directories are created with a mode of `0o755`
by default (with the same windows/umask caveats as files, so maybe
that's `0o775` or some such.) All ctime/mtime/atime/birthtime values
will just be left as the current time.

Gzip-compressed tarballs are inflated with a size bound before any tar
structure checks run. The cap is the smaller of 2 GiB and 1000 times
the compressed size (the same 1000:1 ratio node-tar and npm use).
Exceeding it fails with `tarball exceeds maximum unpacked size` rather
than allocating the decompressed buffer. Raise the ceiling with
`VLT_TAR_MAX_UNPACKED_BYTES` if a legitimate package is larger than 2
GiB unpacked.

It does not do any of the binary linking or other stuff that a package
manager will need to do. It _just_ does the unpack, as ruthlessly fast
as possible, and that's all.

Synchronous IO is used because it is faster and costs less CPU than
the async writers, which pay a libuv round trip per file. The cost is
that inline extraction blocks the event loop while it runs; the unpack
workers move that work off the main thread. Set `VLT_TAR_SYNC=0` to
make `Pool` use the async writers instead -- a kill switch, not a
supported mode.

## Unpack workers

`Pool.unpack()` hands tarballs to a `PlacementPool` of worker threads
(`src/placement-pool.ts`, `src/placement-worker.ts`) once an install
is large enough to pay for their boot: reify calls `Pool.warm(jobs)`
with the number of packages the global store does not already hold,
and a pool nobody warmed starts itself after
`DEFAULT_PLACEMENT_MIN_JOBS` unpacks. Below that, and with no spare
core, unpacking runs as before: inflate on libuv's threadpool, write
on the main thread. Each worker inflates, parses and writes one
tarball at a time. A downloaded tarball is copied to the worker; a
cached one is read from its cache file by the worker itself.

The pool caps the bytes of downloaded tarballs waiting for a worker
(`DEFAULT_HELD_BYTES`). The cap applies once a download has finished,
so it does not bound the downloads in flight; reify's own concurrency
limit does that.

Global store links stay on the main thread. They are a fraction of a
millisecond per package, and on a two-core machine the worker boot and
round trips measured 48% slower than linking inline.

- `VLT_PLACEMENT_THREADS=<n>`: worker count; `1` places inline.
- `VLT_TAR_SYNC=0|1`: the older inline strategies; either disables the
  pool.
