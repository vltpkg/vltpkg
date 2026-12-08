//! Small file system helpers shared by the unpacker and the linker.

use crate::error::Error;
use std::fs;
use std::io;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;

/// `lstat`, where a missing path is `None` and not an error.
pub fn lstat(path: &str) -> Option<fs::Metadata> {
    fs::symlink_metadata(path).ok()
}

/// `rimraf`: remove a file or a whole directory. A path that is
/// already gone is fine.
pub fn remove_all(path: &str) -> io::Result<()> {
    let Some(meta) = lstat(path) else { return Ok(()) };
    let result = if meta.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    };
    match result {
        Err(er) if er.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

/// The directory part and the last part of a normalized path. The
/// directory of `/a` is `/`, and a path without a slash has none.
pub fn split_path(path: &str) -> (&str, &str) {
    match path.rfind('/') {
        Some(0) => ("/", &path[1..]),
        Some(i) => (&path[..i], &path[i + 1..]),
        None => ("", path),
    }
}

// Twelve hex digits that differ per process, like the prefix
// `tmpSuffix()` in unpack.ts builds from `randomBytes(6)`.
fn tmp_prefix() -> &'static str {
    static PREFIX: OnceLock<String> = OnceLock::new();
    PREFIX.get_or_init(|| {
        let mut bytes = [0u8; 6];
        let read = fs::File::open("/dev/urandom")
            .and_then(|mut f| io::Read::read_exact(&mut f, &mut bytes));
        if read.is_err() {
            // No urandom: the clock and the pid still differ between
            // processes that run at the same time.
            let nanos = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_nanos() as u64);
            let seed = nanos ^ (u64::from(std::process::id()) << 32);
            bytes.copy_from_slice(&seed.to_le_bytes()[..6]);
        }
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    })
}

/// A sibling temp path to build `target` in before renaming it into
/// place. Same shape as `tmpName()` in unpack.ts. The random prefix
/// differs from the one JavaScript picked, so the two never produce
/// the same name.
pub fn tmp_name(target: &str) -> String {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let (dir, base) = split_path(target);
    let dir = if dir == "/" { "" } else { dir };
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    format!("{dir}/.{base}.{}.{n}", tmp_prefix())
}

/// Move the finished `tmp` dir to `target`. Whatever is at `target`
/// is moved aside first and removed afterwards.
pub fn rename_into_place(
    tmp: &str,
    target: &str,
    og: &str,
) -> Result<(), Error> {
    let target_exists = lstat(target).is_some();
    if target_exists {
        fs::rename(target, og)
            .map_err(|er| Error::io2(&er, "rename", target, og))?;
    }
    fs::rename(tmp, target)
        .map_err(|er| Error::io2(&er, "rename", tmp, target))?;
    if target_exists {
        remove_all(og).map_err(|er| Error::io(&er, "rm", og))?;
    }
    Ok(())
}

/// Undo a failed placement: put back what was moved aside and remove
/// the temp dir. Errors here are dropped, so the failure that brought
/// us here is the one reported.
pub fn clean_up(tmp: &str, target: &str, og: &str) {
    if lstat(og).is_some() {
        let _ = remove_all(target);
        let _ = fs::rename(og, target);
    }
    let _ = remove_all(tmp);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths() {
        assert_eq!(split_path("/a/b/c"), ("/a/b", "c"));
        assert_eq!(split_path("/c"), ("/", "c"));
        assert_eq!(split_path("a/b.js"), ("a", "b.js"));
        assert_eq!(split_path("b.js"), ("", "b.js"));
        assert!(tmp_name("/c").starts_with("/.c."));
        let a = tmp_name("/a/b/c");
        let b = tmp_name("/a/b/c");
        assert!(a.starts_with("/a/b/.c."));
        assert_ne!(a, b);
    }
}
