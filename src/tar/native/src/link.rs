//! Materialize a global store entry at a target: a port of
//! `linkFromStore` in `src/link-tree.ts`, without the macOS clone.

use crate::error::{is_errno, Error};
use crate::fsutil::{
    clean_up, lstat, remove_all, rename_into_place, split_path, tmp_name,
};
use std::fs;
use std::io::{self, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::sync::atomic::{AtomicBool, Ordering};

/// How a store entry was placed.
#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Placed {
    /// Every file is a hardlink to the store.
    Link,
    /// Every file was copied.
    Copy,
    /// Nothing was placed: no valid index, a damaged entry, a
    /// symlinked parent, or a name clash. The caller unpacks.
    Miss,
}

// Once a link fails for a reason that will not go away (another
// device, no hardlink support, permissions), every later file is
// copied without trying. This is per process, like `copyAll` in
// link-tree.ts.
static COPY_ALL: AtomicBool = AtomicBool::new(false);

/// For tests: forget that links failed.
pub fn reset_copy_all() {
    COPY_ALL.store(false, Ordering::Relaxed);
}

/// The parts of a store entry's sidecar index that placing it needs.
struct Index {
    dirs: Vec<String>,
    /// path, size, executable
    files: Vec<(String, u64, bool)>,
    scripts: bool,
}

// `unsafePath` in store-index.ts: an empty, `.` or `..` segment, or a
// backslash, could escape when joined.
fn is_rel_path(p: &str) -> bool {
    !p.contains('\\')
        && p.split('/').all(|seg| !matches!(seg, "" | "." | ".."))
}

/// Read and validate the index. `None` is a store miss.
fn read_index(store_entry: &str) -> Option<Index> {
    let raw = fs::read(format!("{store_entry}.json")).ok()?;
    let json: serde_json::Value = serde_json::from_slice(&raw).ok()?;
    if json.get("v")?.as_u64()? != 1 {
        return None;
    }
    let scripts = json.get("scripts")?.as_bool()?;
    let mut dirs = Vec::new();
    for d in json.get("dirs")?.as_array()? {
        let d = d.as_str()?;
        if !is_rel_path(d) {
            return None;
        }
        dirs.push(d.to_string());
    }
    let mut files = Vec::new();
    for f in json.get("files")?.as_array()? {
        let f = f.as_array()?;
        if f.len() != 3 {
            return None;
        }
        let path = f[0].as_str()?;
        if !is_rel_path(path) {
            return None;
        }
        let size = f[1].as_f64()?;
        let exec = match f[2].as_u64()? {
            0 => false,
            1 => true,
            _ => return None,
        };
        files.push((path.to_string(), size as u64, exec));
    }
    Some(Index { dirs, files, scripts })
}

/// Why `fill` stopped before the temp dir was complete.
#[derive(Debug, PartialEq)]
enum Stopped {
    /// A source file is gone: the store entry is damaged.
    Damaged,
    /// Two index paths are one name in the target file system.
    Clash,
    /// package.json was copied after another file was linked.
    Mixed,
}

enum Fill {
    Done,
    Stopped(Stopped),
}

/// Place one file. `Ok(None)`: the source is gone.
fn place(
    src: &str,
    dst: &str,
    exec: bool,
    copy: bool,
) -> Result<Option<Placed>, Error> {
    if !copy && !COPY_ALL.load(Ordering::Relaxed) {
        match fs::hard_link(src, dst) {
            Ok(()) => return Ok(Some(Placed::Link)),
            Err(er) if is_errno(&er, libc::ENOENT) => {
                if lstat(src).is_none() {
                    return Ok(None);
                }
                // the target side vanished: node_modules was removed
                // while we were installing
                if lstat(split_path(dst).0).is_none() {
                    return Err(Error::io(&er, "link", src));
                }
                // overlayfs can fail a link across layers with ENOENT
                COPY_ALL.store(true, Ordering::Relaxed);
            }
            Err(er)
                if is_errno(&er, libc::EXDEV)
                    || is_errno(&er, libc::EPERM)
                    || is_errno(&er, libc::EACCES)
                    || is_errno(&er, libc::ENOTSUP) =>
            {
                COPY_ALL.store(true, Ordering::Relaxed);
            }
            // This one file has too many links. Copy it, and keep
            // linking the others.
            Err(er) if is_errno(&er, libc::EMLINK) => {}
            Err(er) => return Err(Error::io(&er, "link", src)),
        }
    }
    let body = match fs::read(src) {
        Ok(body) => body,
        Err(er) if er.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(er) => return Err(Error::io(&er, "open", src)),
    };
    // create_new: only ever a fresh file, never truncate what may be
    // a link into the store
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(if exec { 0o777 } else { 0o666 })
        .open(dst)
        .and_then(|mut f| f.write_all(&body))
        .map_err(|er| Error::io(&er, "open", dst))?;
    // store bins have every exec bit, whatever the umask
    if exec {
        let mode = fs::metadata(src)
            .map_err(|er| Error::io(&er, "stat", src))?
            .permissions()
            .mode()
            & 0o777;
        fs::set_permissions(dst, fs::Permissions::from_mode(mode))
            .map_err(|er| Error::io(&er, "chmod", dst))?;
    }
    Ok(Some(Placed::Copy))
}

fn is_eexist(er: &Error) -> bool {
    er.code == "EEXIST"
}

/// Fill `tmp` from the entry, package.json last, so an interrupted
/// temp dir never looks complete.
fn fill(
    store_entry: &str,
    tmp: &str,
    index: &Index,
    copy: bool,
    verify: bool,
) -> Result<Fill, Error> {
    let mut src = String::with_capacity(store_entry.len() + 128);
    let mut dst = String::with_capacity(tmp.len() + 128);
    let join = |base: &str, rel: &str, out: &mut String| {
        out.clear();
        out.push_str(base);
        out.push('/');
        out.push_str(rel);
    };
    let clash_or = |er: Error| {
        if is_eexist(&er) {
            Ok(Fill::Stopped(Stopped::Clash))
        } else {
            Err(er)
        }
    };

    for d in &index.dirs {
        join(tmp, d, &mut dst);
        if let Err(er) = fs::create_dir(&dst) {
            return clash_or(Error::io(&er, "mkdir", &dst));
        }
    }
    let mut package_json = None;
    let mut linked = false;
    for f in &index.files {
        if f.0 == "package.json" {
            package_json = Some(f);
            continue;
        }
        join(store_entry, &f.0, &mut src);
        join(tmp, &f.0, &mut dst);
        match place(&src, &dst, f.2, copy) {
            Ok(None) => return Ok(Fill::Stopped(Stopped::Damaged)),
            Ok(Some(Placed::Link)) => linked = true,
            Ok(Some(_)) => {}
            Err(er) => return clash_or(er),
        }
    }
    let Some(pj) = package_json else {
        return Ok(Fill::Done);
    };
    join(store_entry, &pj.0, &mut src);
    join(tmp, &pj.0, &mut dst);
    match place(&src, &dst, pj.2, copy) {
        Ok(None) => return Ok(Fill::Stopped(Stopped::Damaged)),
        Ok(Some(Placed::Copy)) if linked => {
            return Ok(Fill::Stopped(Stopped::Mixed))
        }
        Ok(Some(_)) => {}
        Err(er) => return clash_or(er),
    }
    // a debugging spot check: the placed package.json has the size
    // the index recorded
    if verify {
        let size = fs::metadata(&dst)
            .map_err(|er| Error::io(&er, "stat", &dst))?
            .len();
        if size != pj.1 {
            return Ok(Fill::Stopped(Stopped::Damaged));
        }
    }
    Ok(Fill::Done)
}

/// Tell prune-store that this entry was used in a way a link count
/// cannot show: touch the marker next to it, or create it.
fn mark_copied(store_entry: &str) {
    let marker = format!("{store_entry}.copied");
    let touched = std::ffi::CString::new(marker.as_bytes())
        .ok()
        .map(|c| {
            // SAFETY: `c` is a valid NUL-terminated path. A null
            // `times` sets both timestamps to now.
            unsafe {
                libc::utimensat(libc::AT_FDCWD, c.as_ptr(), std::ptr::null(), 0)
            }
        });
    if touched != Some(0) {
        // prune-store may drop an entry without a marker. That only
        // costs a re-explode.
        let _ = fs::OpenOptions::new().append(true).create(true).open(&marker);
    }
}

/// Remove a store entry. The directory goes first: an index without
/// its directory is a plain miss.
fn remove_store_entry(store_entry: &str) {
    let _ = remove_all(store_entry);
    let _ = remove_all(&format!("{store_entry}.json"));
    let _ = remove_all(&format!("{store_entry}.copied"));
}

/// Hardlink (or, with `copy`, copy) the store entry at `store_entry`
/// to `target`, which must be an absolute path.
///
/// The files go into a sibling temp dir that is then renamed to
/// `target`. Files that cannot be linked are copied. If package.json
/// had to be copied after another file was linked, the whole package
/// is copied instead, so a package is never half shared with the
/// store. On a miss `target` is left untouched.
pub fn link_from_store(
    store_entry: &str,
    target: &str,
    copy: bool,
) -> Result<Placed, Error> {
    let Some(index) = read_index(store_entry) else {
        return Ok(Placed::Miss);
    };
    if !lstat(store_entry).is_some_and(|m| m.is_dir()) {
        return Ok(Placed::Miss);
    }
    let parent = split_path(target).0;
    match lstat(parent) {
        Some(m) if m.file_type().is_symlink() => return Ok(Placed::Miss),
        Some(_) => {}
        None => fs::create_dir_all(parent)
            .map_err(|er| Error::io(&er, "mkdir", parent))?,
    }
    let verify = std::env::var("VLT_STORE_VERIFY").is_ok_and(|v| v == "1");

    let tmp = tmp_name(target);
    let og = format!("{tmp}.ORIGINAL");
    let run = || -> Result<Placed, Error> {
        let mkdir = |tmp: &str| {
            fs::create_dir(tmp).map_err(|er| Error::io(&er, "mkdir", tmp))
        };
        mkdir(&tmp)?;
        let mut copied = copy;
        let mut filled = fill(store_entry, &tmp, &index, copied, verify)?;
        if matches!(filled, Fill::Stopped(Stopped::Mixed)) {
            remove_all(&tmp).map_err(|er| Error::io(&er, "rm", &tmp))?;
            mkdir(&tmp)?;
            copied = true;
            filled = fill(store_entry, &tmp, &index, copied, verify)?;
        }
        match filled {
            Fill::Done => {}
            Fill::Stopped(Stopped::Clash) => return Ok(Placed::Miss),
            Fill::Stopped(_) => {
                remove_store_entry(store_entry);
                return Ok(Placed::Miss);
            }
        }
        rename_into_place(&tmp, target, &og)?;
        let copied = copied || COPY_ALL.load(Ordering::Relaxed);
        // The link count stays 1 for a copy, and reify copies a
        // linked package right before its install scripts run.
        if copied || index.scripts {
            mark_copied(store_entry);
        }
        Ok(if copied { Placed::Copy } else { Placed::Link })
    };
    let result = run();
    if !matches!(result, Ok(Placed::Link | Placed::Copy)) {
        clean_up(&tmp, target, &og);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rel_paths() {
        assert!(is_rel_path("a/b.js"));
        assert!(is_rel_path("a"));
        assert!(!is_rel_path(""));
        assert!(!is_rel_path("/a"));
        assert!(!is_rel_path("a/"));
        assert!(!is_rel_path("a//b"));
        assert!(!is_rel_path("a/../b"));
        assert!(!is_rel_path("./a"));
        assert!(!is_rel_path("a\\b"));
    }
}
