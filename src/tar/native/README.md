# vlt-placement

The native placement library for `@vltpkg/tar`. It unpacks tarballs
and links global store entries on its own threads, so that neither
runs on Node's main thread.

`src/native-pool.ts` loads it through `node:ffi` (Node 26.1 and
later). Where it does not load, `@vltpkg/tar` places packages in
JavaScript, exactly as it does without this library.

## Build

```sh
vlr build:native
```

This runs `cargo build --release` and copies the library to
`prebuilds/<platform>-<arch>/`. That is where `src/native-pool.ts`
looks for it, and where the CLI build picks it up. Both `target/` and
`prebuilds/` are ignored by git.

`cargo test` runs the unit tests of the Rust code.

## Layout

- `src/tar.rs` reads the entries of a tarball. It is a port of
  `parseEntries` in `../src/read-entries.ts`, which stays the
  reference: the two must return the same entries for the same bytes.
- `src/inflate.rs` inflates gzip and brotli with the same size limits
  as the JavaScript.
- `src/unpack.rs` writes a tarball's files, a port of `unpackSync`.
- `src/link.rs` places a global store entry, a port of
  `linkFromStore`.
- `src/pool.rs` is the thread pool and the list of finished jobs.
- `src/lib.rs` is the C interface that `node:ffi` calls.

## Settings

- `VLT_NATIVE_PLACEMENT=0` turns native placement off.
- `VLT_NATIVE_PLACEMENT=<path>` loads that library file.
- `VLT_NATIVE_THREADS=<n>` sets the number of threads. The default is
  one per core, at most 8.
