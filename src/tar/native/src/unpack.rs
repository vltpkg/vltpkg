//! Unpack a tarball into a directory: a port of `unpackSync` in
//! `src/unpack.ts`.

use crate::error::Error;
use crate::fsutil::{clean_up, rename_into_place, split_path, tmp_name};
use crate::inflate::decompress;
use crate::tar::{parse_entries, Entry};
use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};

// Paths that differ only by case are one file on these systems.
const FOLD_KEYS: bool = cfg!(any(target_os = "macos", target_os = "windows"));

/// The tarball inside a vlt cache entry file. The file starts with the
/// 4-byte big-endian length of its head, and the body follows the
/// head.
pub fn cache_entry_body(entry: &[u8]) -> Result<&[u8], Error> {
    let head = if entry.len() >= 4 {
        u32::from_be_bytes([entry[0], entry[1], entry[2], entry[3]]) as usize
    } else {
        0
    };
    if head < 7 || head > entry.len() {
        return Err(Error::msg("not a cache entry"));
    }
    Ok(&entry[head..])
}

fn write_entries(entries: &[Entry<'_>], root: &str) -> Result<(), Error> {
    let mut made: HashSet<&str> = HashSet::new();
    let mut mkdir = fs::DirBuilder::new();
    mkdir.recursive(true).mode(0o777);
    let mut path = String::with_capacity(root.len() + 128);
    let place = |rel: &str, path: &mut String| {
        path.clear();
        path.push_str(root);
        if !rel.is_empty() {
            path.push('/');
            path.push_str(rel);
        }
    };

    // Every directory first, in the order the entries name them: a
    // directory entry itself, and the directory of each file.
    for e in entries {
        let dir = match e {
            Entry::Dir { path } => path.as_str(),
            Entry::File { path, .. } => split_path(path).0,
        };
        if made.insert(dir) {
            place(dir, &mut path);
            mkdir
                .create(&path)
                .map_err(|er| Error::io(&er, "mkdir", &path))?;
        }
    }

    for e in entries {
        let Entry::File { path: rel, body, executable } = e else {
            continue;
        };
        place(rel, &mut path);
        // A world-executable file in the tarball is written
        // executable. Some packages have a CLI that is not a declared
        // bin.
        let mode = if *executable { 0o777 } else { 0o666 };
        fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(mode)
            .open(&path)
            .and_then(|mut f| f.write_all(body))
            .map_err(|er| Error::io(&er, "open", &path))?;
    }
    Ok(())
}

/// Unpack `data` into `target`, which must be an absolute path.
///
/// The files are written to a sibling temp dir that is then renamed
/// to `target`, so `target` never holds half a package. `sub` selects
/// one directory of the tarball as the root, see `parse_entries`.
pub fn unpack(
    data: &[u8],
    target: &str,
    is_brotli: bool,
    sub: &str,
    max_unpacked: u64,
) -> Result<(), Error> {
    let buffer = decompress(data, is_brotli, max_unpacked)?;
    let tmp = tmp_name(target);
    let og = format!("{tmp}.ORIGINAL");
    let result = parse_entries(&buffer, sub, FOLD_KEYS)
        .and_then(|entries| write_entries(&entries, &tmp))
        .and_then(|()| rename_into_place(&tmp, target, &og));
    if result.is_err() {
        clean_up(&tmp, target, &og);
    }
    result
}

/// Unpack the tarball in `file`. A negative `offset` means the file is
/// a vlt cache entry. Otherwise the tarball starts `offset` bytes in.
pub fn unpack_file(
    file: &str,
    offset: i64,
    target: &str,
    is_brotli: bool,
    sub: &str,
    max_unpacked: u64,
) -> Result<(), Error> {
    let bytes = fs::read(file).map_err(|er| Error::io(&er, "open", file))?;
    let body = if offset < 0 {
        cache_entry_body(&bytes)?
    } else {
        // like `Buffer.subarray`, an offset past the end leaves nothing
        &bytes[(offset as usize).min(bytes.len())..]
    };
    unpack(body, target, is_brotli, sub, max_unpacked)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_entries() {
        let mut entry = vec![0, 0, 0, 8, 1, 2, 3, 4];
        entry.extend(b"body");
        assert_eq!(cache_entry_body(&entry).unwrap(), b"body");
        assert!(cache_entry_body(&[0, 0, 0, 3, 1, 2, 3]).is_err());
        assert!(cache_entry_body(&[0, 0, 1, 0, 1, 2, 3]).is_err());
        assert!(cache_entry_body(&[1]).is_err());
    }
}
