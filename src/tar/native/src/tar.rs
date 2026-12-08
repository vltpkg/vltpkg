//! A port of `parseEntries` in `src/read-entries.ts`, together with
//! the parts of node-tar's `Header` and `Pax` that decide its result.
//!
//! The JavaScript reader is the reference. This file follows it
//! decision by decision, including the quirks, so that a tarball
//! unpacks to the same files whichever implementation runs. Where a
//! rule looks odd, the comment names the JavaScript it mirrors.

use crate::error::Error;
use std::collections::HashMap;

/// One thing `unpack` writes. `path` is relative to the package root
/// and `/`-separated. A directory's path is empty for the root itself.
#[derive(Debug, PartialEq)]
pub enum Entry<'a> {
    Dir { path: String },
    File { path: String, body: &'a [u8], executable: bool },
}

impl Entry<'_> {
    pub fn path(&self) -> &str {
        match self {
            Entry::Dir { path } | Entry::File { path, .. } => path,
        }
    }
}

/// What a pax header or a GNU long name says about the next header.
///
/// Only `path` and `size` change what a header decodes to. The flags
/// record that a field was present: node-tar then skips reading the
/// header's own number for it, and a malformed number that is never
/// read cannot fail the tarball.
#[derive(Debug, Default, Clone)]
struct Extended {
    path: Option<String>,
    size: Option<f64>,
    uid: bool,
    gid: bool,
    mtime: bool,
    atime: bool,
    ctime: bool,
}

/// The header types `parseEntries` acts on. Every other type is
/// skipped along with its body.
#[derive(Debug, PartialEq, Clone, Copy)]
enum Kind {
    File,
    Directory,
    GlobalExtended,
    Extended,
    LongPath,
    Other,
}

struct Header {
    null_block: bool,
    cksum_valid: bool,
    kind: Kind,
    path: String,
    mode: Option<f64>,
    size: Option<f64>,
}

/// A header field could not be read: node-tar throws, and
/// `readHeader` turns that into "unreadable header".
struct Unreadable;

// JavaScript's `.` does not match these.
fn is_line_terminator(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

// What `String.prototype.trim` and `parseInt` skip. Unicode's
// White_Space property differs in two characters: it has U+0085 and
// lacks U+FEFF.
fn is_js_whitespace(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

/// `s.replace(/\0.*/, '')`: drop the first NUL and what follows it,
/// up to the next line terminator.
fn strip_nul(s: &str) -> String {
    let Some(i) = s.find('\0') else {
        return s.to_string();
    };
    let rest = &s[i + 1..];
    match rest.find(is_line_terminator) {
        Some(j) => format!("{}{}", &s[..i], &rest[j..]),
        None => s[..i].to_string(),
    }
}

/// `decString` in node-tar's header.js.
fn dec_string(field: &[u8]) -> String {
    // Almost every field is ASCII with NUL padding.
    if field.is_ascii() {
        let end = field.iter().position(|&b| b == 0);
        let Some(end) = end else {
            // is_ascii() makes this valid UTF-8
            return String::from_utf8_lossy(field).into_owned();
        };
        let rest = &field[end + 1..];
        if !rest.iter().any(|&b| b == b'\n' || b == b'\r') {
            return String::from_utf8_lossy(&field[..end]).into_owned();
        }
    }
    strip_nul(&String::from_utf8_lossy(field))
}

/// `parseInt(s, radix)` for an already trimmed string: an optional
/// sign, then as many digits as there are. `None` is NaN.
fn parse_int(s: &str, radix: u32) -> Option<f64> {
    let s = s.trim_start_matches(is_js_whitespace);
    let (negative, digits) = match s.as_bytes().first() {
        Some(b'-') => (true, &s[1..]),
        Some(b'+') => (false, &s[1..]),
        _ => (false, s),
    };
    let mut value = 0f64;
    let mut any = false;
    for c in digits.chars() {
        let Some(d) = c.to_digit(radix) else { break };
        value = value * f64::from(radix) + f64::from(d);
        any = true;
    }
    if !any {
        return None;
    }
    Some(if negative { -value } else { value })
}

/// `decSmallNumber`: an octal number as text. The text ends at the
/// first NUL that has no line terminator after it, which is what
/// `/\0.*$/` matches.
fn dec_small_number(field: &[u8]) -> Option<f64> {
    let text = String::from_utf8_lossy(field);
    let mut end = text.len();
    for (i, c) in text.char_indices() {
        if c == '\0' && !text[i + 1..].contains(is_line_terminator) {
            end = i;
            break;
        }
    }
    let trimmed = text[..end].trim_matches(is_js_whitespace);
    parse_int(trimmed, 8)
}

fn is_safe_integer(n: f64) -> bool {
    n.is_finite() && n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0
}

/// `large.parse` in node-tar: a base-256 number. The sums are done in
/// floating point, in the same order, so the same inputs lose
/// precision (and are then rejected) in both implementations.
fn dec_large_number(field: &[u8]) -> Result<f64, Unreadable> {
    let len = field.len();
    let value = match field[0] {
        0x80 => {
            let buf = &field[1..];
            let mut sum = 0f64;
            for i in (0..buf.len()).rev() {
                let byte = f64::from(buf[i]);
                if byte != 0.0 {
                    sum += byte * 256f64.powi((buf.len() - i - 1) as i32);
                }
            }
            sum
        }
        0xff => {
            let mut sum = 0f64;
            let mut flipped = false;
            for i in (0..len).rev() {
                let byte = field[i];
                let f = if flipped {
                    0xff ^ byte
                } else if byte == 0 {
                    0
                } else {
                    flipped = true;
                    (0xff ^ byte).wrapping_add(1)
                };
                if f != 0 {
                    sum -= f64::from(f) * 256f64.powi((len - i - 1) as i32);
                }
            }
            sum
        }
        _ => return Err(Unreadable),
    };
    if is_safe_integer(value) {
        Ok(value)
    } else {
        Err(Unreadable)
    }
}

/// `decNumber`: octal text, or base-256 when the first byte has its
/// high bit set. `None` is JavaScript's `undefined`.
fn dec_number(field: &[u8]) -> Result<Option<f64>, Unreadable> {
    if field[0] & 0x80 != 0 {
        dec_large_number(field).map(Some)
    } else {
        Ok(dec_small_number(field))
    }
}

// The type flags node-tar knows (`types.name`). NUL is the old way of
// writing a regular file.
fn is_code(flag: u8) -> bool {
    matches!(
        flag,
        0 | b'0'..=b'7'
            | b'g'
            | b'x'
            | b'A'
            | b'D'
            | b'I'
            | b'K'
            | b'L'
            | b'M'
            | b'N'
            | b'S'
            | b'V'
            | b'X'
    )
}

// `types.normalFsTypes`: the entries a pax header can describe.
fn is_normal_fs(flag: u8) -> bool {
    matches!(flag, 0 | b'0'..=b'7' | b'D')
}

const USTAR: &[u8] = b"ustar\x0000";

/// `Header.decode` in node-tar, for the fields `parseEntries` reads.
fn decode(
    block: &[u8],
    ex: Option<&Extended>,
    gex: Option<&Extended>,
) -> Result<Header, Unreadable> {
    let flag = block[156];
    // A pax header describes the next file entry. It is not applied to
    // an extension header that sits in between.
    let normal = is_normal_fs(flag);
    let exf = if normal { ex } else { None };
    let gexf = if normal { gex } else { None };
    let has = |f: fn(&Extended) -> bool| {
        exf.is_some_and(f) || gexf.is_some_and(f)
    };

    let mut path = match exf.and_then(|e| e.path.clone()) {
        Some(p) => p,
        None => dec_string(&block[0..100]),
    };
    let mode = dec_number(&block[100..108])?;
    if !has(|e| e.uid) {
        dec_number(&block[108..116])?;
    }
    if !has(|e| e.gid) {
        dec_number(&block[116..124])?;
    }
    let pax_size = exf.and_then(|e| e.size).or(gexf.and_then(|e| e.size));
    let mut size = match pax_size {
        Some(s) => Some(s),
        None => dec_number(&block[124..136])?.filter(|n| *n >= 0.0),
    };
    if !has(|e| e.mtime) {
        dec_number(&block[136..148])?;
    }
    // node-tar reads 12 bytes here, 4 past the checksum field
    let cksum = dec_number(&block[148..160])?;

    // An unknown flag leaves the type `Unsupported`.
    let mut kind = if !is_code(flag) {
        Kind::Other
    } else {
        match flag {
            0 | b'0' => Kind::File,
            b'5' => Kind::Directory,
            b'g' => Kind::GlobalExtended,
            b'x' | b'X' => Kind::Extended,
            b'L' | b'N' => Kind::LongPath,
            _ => Kind::Other,
        }
    };
    // old tar versions marked dirs as a file with a trailing /
    if kind == Kind::File && path.ends_with('/') {
        kind = Kind::Directory;
    }
    // a directory has no body, whatever its size field says
    if kind == Kind::Directory {
        size = Some(0.0);
    }

    if &block[257..265] == USTAR {
        dec_number(&block[329..337])?;
        dec_number(&block[337..345])?;
        if block[475] != 0 {
            // definitely a prefix, definitely >130 chars
            let prefix = dec_string(&block[345..500]);
            path = format!("{prefix}/{path}");
        } else {
            let prefix = dec_string(&block[345..475]);
            if !prefix.is_empty() {
                path = format!("{prefix}/{path}");
            }
            // these two look at the pending headers even when they
            // are not applied to this block
            if !(ex.is_some_and(|e| e.atime) || gex.is_some_and(|e| e.atime))
            {
                dec_number(&block[476..488])?;
            }
            if !(ex.is_some_and(|e| e.ctime) || gex.is_some_and(|e| e.ctime))
            {
                dec_number(&block[488..500])?;
            }
        }
    }

    let mut sum: u32 = 8 * 0x20;
    for b in &block[0..148] {
        sum += u32::from(*b);
    }
    for b in &block[156..512] {
        sum += u32::from(*b);
    }
    Ok(Header {
        null_block: cksum.is_none() && sum == 8 * 0x20,
        cksum_valid: cksum == Some(f64::from(sum)),
        kind,
        path,
        mode,
        size,
    })
}

/// `Number(v)` for a string, as the pax `size` field is read.
fn js_number(v: &str) -> f64 {
    let s = v.trim_matches(is_js_whitespace);
    if s.is_empty() {
        return 0.0;
    }
    match s {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    let radix = match s.get(..2) {
        Some("0x" | "0X") => Some(16),
        Some("0o" | "0O") => Some(8),
        Some("0b" | "0B") => Some(2),
        _ => None,
    };
    if let Some(radix) = radix {
        let digits = &s[2..];
        if digits.is_empty() {
            return f64::NAN;
        }
        let mut value = 0f64;
        for c in digits.chars() {
            let Some(d) = c.to_digit(radix) else {
                return f64::NAN;
            };
            value = value * f64::from(radix) + f64::from(d);
        }
        return value;
    }
    // A decimal literal: sign, digits with an optional point, and an
    // optional exponent. Rust's parser also takes "inf" and "nan",
    // which JavaScript does not, so the shape is checked first.
    let b = s.as_bytes();
    let mut i = 0;
    if matches!(b.first(), Some(b'+' | b'-')) {
        i += 1;
    }
    let int_start = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    let int_digits = i - int_start;
    let mut frac_digits = 0;
    if i < b.len() && b[i] == b'.' {
        i += 1;
        let frac_start = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        frac_digits = i - frac_start;
    }
    if int_digits == 0 && frac_digits == 0 {
        return f64::NAN;
    }
    if i < b.len() && matches!(b[i], b'e' | b'E') {
        i += 1;
        if i < b.len() && matches!(b[i], b'+' | b'-') {
            i += 1;
        }
        let exp_start = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == exp_start {
            return f64::NAN;
        }
    }
    if i != b.len() {
        return f64::NAN;
    }
    s.parse::<f64>().unwrap_or(f64::NAN)
}

/// `Pax.parse` in node-tar: the fields of a pax header body.
fn parse_pax(body: &str) -> Extended {
    let mut ex = Extended::default();
    let body = body.strip_suffix('\n').unwrap_or(body);
    for line in body.split('\n') {
        // Each record starts with its own length in bytes, counting
        // the newline that split() removed.
        let Some(n) = parse_int(line, 10) else { continue };
        if n != (line.len() + 1) as f64 {
            continue;
        }
        // `line.slice((n + ' ').length)`, which counts UTF-16 units
        let skip = (n as u64).to_string().len() + 1;
        let mut units = 0;
        let mut at = None;
        for (i, c) in line.char_indices() {
            if units == skip {
                at = Some(i);
                break;
            }
            units += c.len_utf16();
        }
        let rest = match at {
            Some(i) => &line[i..],
            None if units == skip => "",
            // the cut would split a surrogate pair: no key can match
            None => continue,
        };
        let (key, value) = match rest.split_once('=') {
            Some((k, v)) => (k, v),
            None => (rest, ""),
        };
        if key.is_empty() {
            continue;
        }
        // `/^SCHILY\.(dev|ino|nlink)/` is replaced by its capture
        let key: String = match key.strip_prefix("SCHILY.") {
            Some(k)
                if k.starts_with("dev")
                    || k.starts_with("ino")
                    || k.starts_with("nlink") =>
            {
                k.to_string()
            }
            _ => key.to_string(),
        };
        let value = strip_nul(value);
        match key.as_str() {
            "path" => ex.path = Some(value),
            "size" => {
                let s = js_number(&value);
                if s >= 0.0 {
                    ex.size = Some(s);
                }
            }
            "uid" => ex.uid = true,
            "gid" => ex.gid = true,
            "mtime" => ex.mtime = true,
            "atime" => ex.atime = true,
            "ctime" => ex.ctime = true,
            _ => {}
        }
    }
    ex
}

/// `findTarDir`: the first directory of a path, with its slash. This
/// is usually `package/`.
fn find_tar_dir(path: &str) -> Option<String> {
    let from = if path.starts_with("./") { 2 } else { 0 };
    let i = from + path.get(from..)?.find('/')?;
    let chomp = &path[..i];
    if matches!(chomp, "." | ".." | "" | "./." | "./.." | "./") {
        return None;
    }
    Some(format!("{chomp}/"))
}

/// `p.replace(/[\\/]+/g, '/')`
fn collapse_separators(p: &str) -> String {
    let mut out = String::with_capacity(p.len());
    let mut in_run = false;
    for c in p.chars() {
        if c == '/' || c == '\\' {
            if !in_run {
                out.push('/');
            }
            in_run = true;
        } else {
            out.push(c);
            in_run = false;
        }
    }
    out
}

/// `entryPath` without a drive: where an entry lands under the root,
/// or `None` when it would land outside.
fn entry_path(sub: &str) -> Option<String> {
    if sub.starts_with('/') {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in sub.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

fn tar_error(message: &str) -> Error {
    Error::msg(message)
}

/// Walk the headers of an inflated tarball and collect what `unpack`
/// writes, in the order the JavaScript reader returns it.
///
/// `sub` is `subdir(path)` from read-entries.ts: empty, or a directory
/// under the tarball's root dir with a trailing slash. `fold` makes
/// paths that differ only by case collide, as they do on macOS.
pub fn parse_entries<'a>(
    buffer: &'a [u8],
    sub: &str,
    fold: bool,
) -> Result<Vec<Entry<'a>>, Error> {
    if buffer.len() >= 2 && buffer[0] == 0x1f && buffer[1] == 0x8b {
        return Err(tar_error("still gzipped after unzipping"));
    }
    if buffer.len() % 512 != 0 {
        return Err(tar_error(
            "Invalid tarball: length not divisible by 512",
        ));
    }
    if buffer.len() < 1024
        || buffer[buffer.len() - 1024..].iter().any(|&b| b != 0)
    {
        return Err(tar_error(
            "Invalid tarball: not terminated by 1024 null bytes",
        ));
    }

    // A JavaScript Map keeps the position of a key's first insertion
    // when the key is set again. `order` plus `index` does the same.
    let mut order: Vec<Entry<'a>> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    let mut tar_dir: Option<String> = None;
    let mut offset = 0usize;
    let mut ex: Option<Extended> = None;
    let mut gex: Option<Extended> = None;

    while offset < buffer.len() {
        let h = decode(
            &buffer[offset..offset + 512],
            ex.as_ref(),
            gex.as_ref(),
        )
        .map_err(|_| tar_error("Invalid tarball: unreadable header"))?;
        if h.null_block {
            break;
        }
        offset += 512;
        // a pending header applies to the one header after it
        ex = None;
        gex = None;
        // skip invalid headers
        if !h.cksum_valid {
            continue;
        }
        let size = h.size.unwrap_or(0.0);
        // only a pax `size` can be fractional or beyond 2^53
        if !is_safe_integer(size) {
            return Err(tar_error(
                "Invalid tarball: entry size is not a safe integer",
            ));
        }
        let size = size as u64;
        // the body may not run into the two zero blocks at the end
        let limit = (buffer.len() - 1024) as u64;
        let padded = size.div_ceil(512).saturating_mul(512);
        let end = (offset as u64).saturating_add(padded);
        if end > limit {
            return Err(tar_error(
                "Invalid tarball: entry runs past the end",
            ));
        }
        let body = &buffer[offset..offset + size as usize];
        offset = end as usize;

        match h.kind {
            Kind::File | Kind::Directory => {
                if h.path.is_empty() {
                    continue;
                }
                // the root dir is the first dir of the first entry
                // that has one
                if tar_dir.is_none() {
                    tar_dir =
                        find_tar_dir(&h.path).map(|d| format!("{d}{sub}"));
                }
                let Some(dir) = &tar_dir else { continue };
                let p = collapse_separators(&h.path);
                let Some(below) = p.strip_prefix(dir.as_str()) else {
                    continue;
                };
                let Some(rel) = entry_path(below) else { continue };
                let key = if fold { rel.to_lowercase() } else { rel.clone() };
                let prev = index.get(&key).copied();
                // A repeated path is fine, the last one wins. A path
                // that is a file and then a directory, or the reverse,
                // would silently discard data.
                let collision = || {
                    Error::msg("file/directory collision in tarball")
                };
                if h.kind == Kind::Directory {
                    if let Some(i) = prev {
                        if matches!(order[i], Entry::File { .. }) {
                            return Err(collision());
                        }
                        order[i] = Entry::Dir { path: rel };
                    } else {
                        index.insert(key, order.len());
                        order.push(Entry::Dir { path: rel });
                    }
                    continue;
                }
                // a file cannot replace the root dir
                if rel.is_empty() {
                    continue;
                }
                let entry = Entry::File {
                    path: rel,
                    body,
                    // `1 === (mode & 1)`: an odd mode
                    executable: h
                        .mode
                        .is_some_and(|m| (m as i64) & 1 == 1),
                };
                if let Some(i) = prev {
                    if matches!(order[i], Entry::Dir { .. }) {
                        return Err(collision());
                    }
                    order[i] = entry;
                } else {
                    index.insert(key, order.len());
                    order.push(entry);
                }
            }
            Kind::GlobalExtended => {
                gex = Some(parse_pax(&String::from_utf8_lossy(body)));
            }
            Kind::Extended => {
                ex = Some(parse_pax(&String::from_utf8_lossy(body)));
            }
            Kind::LongPath => {
                ex = Some(Extended {
                    path: Some(strip_nul(&String::from_utf8_lossy(body))),
                    ..Extended::default()
                });
            }
            Kind::Other => {}
        }
    }

    if !sub.is_empty() && order.is_empty() {
        return Err(tar_error("path not found in tarball"));
    }
    Ok(order)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tar_dir() {
        assert_eq!(find_tar_dir("package/a.js").as_deref(), Some("package/"));
        assert_eq!(find_tar_dir("./pkg/a.js").as_deref(), Some("./pkg/"));
        assert_eq!(find_tar_dir("a.js"), None);
        assert_eq!(find_tar_dir("./a.js"), None);
        assert_eq!(find_tar_dir("../a.js"), None);
        assert_eq!(find_tar_dir("/a.js"), None);
        assert_eq!(find_tar_dir(""), None);
    }

    #[test]
    fn entry_paths() {
        assert_eq!(entry_path("a/b.js").as_deref(), Some("a/b.js"));
        assert_eq!(entry_path("a/").as_deref(), Some("a"));
        assert_eq!(entry_path("").as_deref(), Some(""));
        assert_eq!(entry_path("a/../b").as_deref(), Some("b"));
        assert_eq!(entry_path("./a/./b").as_deref(), Some("a/b"));
        assert_eq!(entry_path("c:foo").as_deref(), Some("c:foo"));
        assert_eq!(entry_path("../a"), None);
        assert_eq!(entry_path("a/../../b"), None);
        assert_eq!(entry_path("/a"), None);
    }

    #[test]
    fn numbers() {
        assert_eq!(dec_small_number(b"0000644\0"), Some(420.0));
        assert_eq!(dec_small_number(b"  644 \0"), Some(420.0));
        assert_eq!(dec_small_number(b"\0\0\0\0"), None);
        assert_eq!(dec_small_number(b"0123456 0\0\0\0"), Some(42798.0));
        assert_eq!(js_number(""), 0.0);
        assert_eq!(js_number(" 12 "), 12.0);
        assert_eq!(js_number("0x10"), 16.0);
        assert_eq!(js_number("1e3"), 1000.0);
        assert_eq!(js_number(".5"), 0.5);
        assert!(js_number("inf").is_nan());
        assert!(js_number("nan").is_nan());
        assert!(js_number("12abc").is_nan());
        assert!(js_number("-1") < 0.0);
        assert!(dec_large_number(&[0x80, 0, 0, 0, 0, 0, 0, 1])
            .is_ok_and(|n| n == 1.0));
        assert!(dec_large_number(&[0xff; 8]).is_ok_and(|n| n == -1.0));
        assert!(dec_large_number(&[0x81, 0, 0, 0]).is_err());
        assert!(dec_large_number(&[0x80, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]).is_err());
    }

    #[test]
    fn strings() {
        assert_eq!(dec_string(b"abc\0\0\0"), "abc");
        assert_eq!(dec_string(b"abc\0def\nghi"), "abc\nghi");
        assert_eq!(dec_string(b"abc"), "abc");
        assert_eq!(strip_nul("a\0b"), "a");
        assert_eq!(collapse_separators("a//b\\\\c/\\d"), "a/b/c/d");
    }

    #[test]
    fn pax() {
        let ex = parse_pax("18 path=package/x\n12 size=123\n");
        assert_eq!(ex.path.as_deref(), Some("package/x"));
        assert_eq!(ex.size, Some(123.0));
        // a wrong length is skipped
        let ex = parse_pax("99 path=package/x\n");
        assert_eq!(ex.path, None);
        let ex = parse_pax("13 size=-123\n19 SCHILY.dev=1234\n8 uid=1\n");
        assert_eq!(ex.size, None);
        assert!(ex.uid);
    }

    #[test]
    fn rejects_bad_framing() {
        assert!(parse_entries(&[0u8; 100], "", false).is_err());
        assert!(parse_entries(&[0u8; 512], "", false).is_err());
        assert!(parse_entries(&[1u8; 1024], "", false).is_err());
        assert_eq!(parse_entries(&[0u8; 1024], "", false).unwrap().len(), 0);
        assert!(parse_entries(&[0u8; 1024], "x/", false).is_err());
    }
}
