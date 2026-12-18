//! The one error type every job reports. `code` and `message` cross
//! the FFI boundary as text, and the JavaScript side rebuilds an
//! `Error` from them, the same way it does for a worker thread.

use std::io;

#[derive(Debug, Clone, PartialEq)]
pub struct Error {
    /// An errno name (`ENOENT`) or one of vlt's own codes
    /// (`ETARLIMIT`). Empty when the JavaScript error has no code.
    pub code: String,
    pub message: String,
}

impl Error {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Error { code: code.to_string(), message: message.into() }
    }

    /// An error with a message and no code, like `error('...')`.
    pub fn msg(message: impl Into<String>) -> Self {
        Error::new("", message)
    }

    /// A failed syscall, worded the way Node words it:
    /// `ENOENT: no such file or directory, open '/x'`.
    pub fn io(er: &io::Error, syscall: &str, path: &str) -> Self {
        let (code, text) = describe(er);
        Error { message: format!("{code}: {text}, {syscall} '{path}'"), code }
    }

    /// A failed syscall on two paths: `..., rename '/a' -> '/b'`.
    pub fn io2(er: &io::Error, syscall: &str, from: &str, to: &str) -> Self {
        let (code, text) = describe(er);
        Error {
            message: format!("{code}: {text}, {syscall} '{from}' -> '{to}'"),
            code,
        }
    }
}

// The errno name and libuv's text for it, which is what Node prints.
// An errno that is not in the table gets `E<number>` and the system's
// own text.
fn describe(er: &io::Error) -> (String, String) {
    let Some(n) = er.raw_os_error() else {
        return ("EIO".to_string(), er.to_string());
    };
    let (name, text) = match n {
        libc::EPERM => ("EPERM", "operation not permitted"),
        libc::ENOENT => ("ENOENT", "no such file or directory"),
        libc::EIO => ("EIO", "i/o error"),
        libc::EBADF => ("EBADF", "bad file descriptor"),
        libc::ENOMEM => ("ENOMEM", "not enough memory"),
        libc::EACCES => ("EACCES", "permission denied"),
        libc::EBUSY => ("EBUSY", "resource busy or locked"),
        libc::EEXIST => ("EEXIST", "file already exists"),
        libc::EXDEV => ("EXDEV", "cross-device link not permitted"),
        libc::ENOTDIR => ("ENOTDIR", "not a directory"),
        libc::EISDIR => ("EISDIR", "illegal operation on a directory"),
        libc::EINVAL => ("EINVAL", "invalid argument"),
        libc::ENFILE => ("ENFILE", "file table overflow"),
        libc::EMFILE => ("EMFILE", "too many open files"),
        libc::EFBIG => ("EFBIG", "file too large"),
        libc::ENOSPC => ("ENOSPC", "no space left on device"),
        libc::EROFS => ("EROFS", "read-only file system"),
        libc::EMLINK => ("EMLINK", "too many links"),
        libc::ENAMETOOLONG => ("ENAMETOOLONG", "name too long"),
        libc::ENOTEMPTY => ("ENOTEMPTY", "directory not empty"),
        libc::ELOOP => ("ELOOP", "too many symbolic links encountered"),
        libc::ENOTSUP => ("ENOTSUP", "operation not supported on socket"),
        libc::EDQUOT => ("EDQUOT", "disk quota exceeded"),
        libc::ESTALE => ("ESTALE", "stale file handle"),
        libc::ETXTBSY => ("ETXTBSY", "text file is busy"),
        _ => {
            // Rust appends " (os error N)", which Node does not print.
            let text = er.to_string();
            let text = match text.find(" (os error") {
                Some(i) => text[..i].to_lowercase(),
                None => text,
            };
            return (format!("E{n}"), text);
        }
    };
    (name.to_string(), text.to_string())
}

/// True when the IO error is this errno.
pub fn is_errno(er: &io::Error, errno: i32) -> bool {
    er.raw_os_error() == Some(errno)
}
