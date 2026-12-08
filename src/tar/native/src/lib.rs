//! Native placement for `@vltpkg/tar`: unpack tarballs and link global
//! store entries on native threads.
//!
//! The JavaScript in `src/native-pool.ts` loads this library through
//! `node:ffi` and calls the `vlt_pool_*` functions below. Everything
//! else in the crate is plain Rust with no knowledge of Node.

#![cfg(unix)]

pub mod error;
pub mod fsutil;
pub mod inflate;
pub mod link;
pub mod pool;
pub mod tar;
pub mod unpack;

use pool::{Job, Pool};
use std::ffi::{c_char, CStr};
use std::panic::catch_unwind;
use std::sync::Arc;

/// Bumped whenever a function below changes its signature or the
/// record format of `vlt_pool_drain` changes. The JavaScript side
/// refuses a library with another version.
pub const ABI_VERSION: u32 = 1;

#[no_mangle]
pub extern "C" fn vlt_abi_version() -> u32 {
    ABI_VERSION
}

/// Start a pool with `threads` workers. Returns a handle for the other
/// functions, or null.
#[no_mangle]
pub extern "C" fn vlt_pool_new(threads: u32) -> *const Pool {
    catch_unwind(|| match Pool::start(threads as usize) {
        Some(pool) => Arc::into_raw(pool),
        None => std::ptr::null(),
    })
    .unwrap_or(std::ptr::null())
}

/// The file descriptor that becomes readable when results are ready.
/// The caller owns it and closes it.
///
/// # Safety
/// `pool` must be a handle from `vlt_pool_new` that was not closed.
#[no_mangle]
pub unsafe extern "C" fn vlt_pool_fd(pool: *const Pool) -> i32 {
    (*pool).read_fd()
}

// A C string argument as an owned String. Null is the empty string.
unsafe fn text(s: *const c_char) -> String {
    if s.is_null() {
        return String::new();
    }
    CStr::from_ptr(s).to_string_lossy().into_owned()
}

/// Queue the unpack of the `len` bytes at `data` into `target`. The
/// bytes are copied before this returns. Returns 1 when queued and 0
/// when the pool is closed.
///
/// # Safety
/// `pool` must be a live handle, `data` must point to `len` readable
/// bytes, and `target` and `sub` must be NUL-terminated strings.
#[no_mangle]
pub unsafe extern "C" fn vlt_pool_unpack(
    pool: *const Pool,
    id: u32,
    data: *const u8,
    len: u64,
    target: *const c_char,
    is_brotli: u32,
    sub: *const c_char,
) -> i32 {
    let data = if data.is_null() || len == 0 {
        Vec::new()
    } else {
        std::slice::from_raw_parts(data, len as usize).to_vec()
    };
    let job = Job::Unpack {
        id,
        data,
        target: text(target),
        is_brotli: is_brotli != 0,
        sub: text(sub),
    };
    i32::from((*pool).submit(job))
}

/// Queue the unpack of the tarball in `file`. A negative `offset`
/// means the file is a vlt cache entry; otherwise the tarball starts
/// `offset` bytes in.
///
/// # Safety
/// `pool` must be a live handle, and the strings NUL-terminated.
#[no_mangle]
pub unsafe extern "C" fn vlt_pool_unpack_file(
    pool: *const Pool,
    id: u32,
    file: *const c_char,
    offset: i64,
    target: *const c_char,
    is_brotli: u32,
    sub: *const c_char,
) -> i32 {
    let job = Job::UnpackFile {
        id,
        file: text(file),
        offset,
        target: text(target),
        is_brotli: is_brotli != 0,
        sub: text(sub),
    };
    i32::from((*pool).submit(job))
}

/// Queue the placement of the global store entry `store_entry` at
/// `target`: hardlinked, or copied when `copy` is not 0.
///
/// # Safety
/// `pool` must be a live handle, and the strings NUL-terminated.
#[no_mangle]
pub unsafe extern "C" fn vlt_pool_link(
    pool: *const Pool,
    id: u32,
    store_entry: *const c_char,
    target: *const c_char,
    copy: u32,
) -> i32 {
    let job = Job::Link {
        id,
        store_entry: text(store_entry),
        target: text(target),
        copy: copy != 0,
    };
    i32::from((*pool).submit(job))
}

/// Copy the results that are ready into the `cap` bytes at `out`. See
/// `Pool::drain` for the record format. Returns the bytes written, 0
/// when nothing is ready.
///
/// # Safety
/// `pool` must be a live handle and `out` must point to `cap` writable
/// bytes.
#[no_mangle]
pub unsafe extern "C" fn vlt_pool_drain(
    pool: *const Pool,
    out: *mut u8,
    cap: u32,
) -> u32 {
    let out = std::slice::from_raw_parts_mut(out, cap as usize);
    (*pool).drain(out) as u32
}

/// Stop the workers and give the handle back. A job that is running
/// finishes, queued jobs are dropped, and the handle must not be used
/// again.
///
/// # Safety
/// `pool` must be a live handle. This must be the last call with it.
#[no_mangle]
pub unsafe extern "C" fn vlt_pool_close(pool: *const Pool) {
    (*pool).close();
    drop(Arc::from_raw(pool));
}
