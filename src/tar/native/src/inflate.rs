//! Inflate a tarball body, with the same rules and limits as
//! `decompressSync` in `src/read-entries.ts`.

use crate::error::Error;
use std::borrow::Cow;
use std::io::Read;

// Matches node-tar's MAX_DECOMPRESSION_RATIO.
const MAX_DECOMPRESSION_RATIO: u64 = 1000;

const DEFAULT_MAX_UNPACKED_BYTES: u64 = 2 * 1024 * 1024 * 1024;

const MIN_CHUNK: u64 = 64 * 1024;
const MAX_CHUNK: u64 = 256 * 1024 * 1024;

/// The cap on inflated bytes from `VLT_TAR_MAX_UNPACKED_BYTES`, read
/// the way the JavaScript reads it: a number of at least 1, or the
/// 2 GiB default.
pub fn max_unpacked_bytes() -> u64 {
    std::env::var("VLT_TAR_MAX_UNPACKED_BYTES")
        .ok()
        .and_then(|raw| raw.trim().parse::<f64>().ok())
        .filter(|n| n.is_finite() && *n >= 1.0)
        .map_or(DEFAULT_MAX_UNPACKED_BYTES, |n| n.floor() as u64)
}

fn too_large() -> Error {
    Error::new("ETARLIMIT", "tarball exceeds maximum unpacked size")
}

// A stream that ends early, with Node's code and message for it.
fn truncated() -> Error {
    Error::new("Z_BUF_ERROR", "unexpected end of file")
}

fn is_gzip(b: &[u8]) -> bool {
    b.len() >= 2 && b[0] == 0x1f && b[1] == 0x8b
}

// The first allocation. The size is a guess, so a wrong one only
// costs a reallocation.
fn first_chunk(want: u64, max: u64) -> usize {
    MAX_CHUNK.min(MIN_CHUNK.max(want.min(max + 1))) as usize
}

/// Read everything from `reader` into `out`, failing once `out` holds
/// more than `max` bytes.
fn read_capped(
    reader: &mut impl Read,
    out: &mut Vec<u8>,
    max: u64,
    what: &str,
) -> Result<(), Error> {
    let room = (max + 1).saturating_sub(out.len() as u64);
    reader.take(room).read_to_end(out).map_err(|er| {
        if er.kind() == std::io::ErrorKind::UnexpectedEof {
            truncated()
        } else {
            Error::new("Z_DATA_ERROR", format!("{what}: {er}"))
        }
    })?;
    if out.len() as u64 > max {
        return Err(too_large());
    }
    Ok(())
}

fn brotli(input: &[u8], max: u64) -> Result<Vec<u8>, Error> {
    let mut out =
        Vec::with_capacity(first_chunk(input.len() as u64 * 8, max));
    let mut reader = brotli_decompressor::Decompressor::new(input, 64 * 1024);
    read_capped(&mut reader, &mut out, max, "invalid brotli data")?;
    Ok(out)
}

fn gunzip(input: &[u8], max: u64) -> Result<Vec<u8>, Error> {
    // The gzip trailer holds the inflated size of the last member,
    // modulo 2^32.
    let hint = u32::from_le_bytes(
        input[input.len() - 4..].try_into().unwrap_or([0; 4]),
    );
    let mut out = Vec::with_capacity(first_chunk(u64::from(hint) + 1, max));
    let mut rest = input;
    loop {
        let mut member = flate2::bufread::GzDecoder::new(rest);
        read_capped(&mut member, &mut out, max, "invalid gzip data")?;
        rest = member.into_inner();
        // Node inflates what follows as another member, unless it
        // starts with a zero byte: trailing zeros are padding.
        if rest.is_empty() || rest[0] == 0 {
            return Ok(out);
        }
    }
}

/// Inflate a tarball body. Brotli has no magic bytes, so the caller
/// says when the body is brotli. Gzip is detected from its magic
/// bytes, and anything else is taken for a plain tar.
pub fn decompress(
    input: &[u8],
    is_brotli: bool,
    ceiling: u64,
) -> Result<Cow<'_, [u8]>, Error> {
    let max = ceiling.min((input.len() as u64) * MAX_DECOMPRESSION_RATIO);
    if is_brotli {
        return brotli(input, max).map(Cow::Owned);
    }
    if is_gzip(input) {
        // a gzip stream is at least a header and a trailer
        if input.len() < 18 {
            return Err(truncated());
        }
        return gunzip(input, max).map(Cow::Owned);
    }
    Ok(Cow::Borrowed(input))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn gz(data: &[u8]) -> Vec<u8> {
        let mut e = flate2::write::GzEncoder::new(
            Vec::new(),
            flate2::Compression::default(),
        );
        e.write_all(data).unwrap();
        e.finish().unwrap()
    }

    #[test]
    fn raw_passes_through() {
        let out = decompress(b"hello", false, 100).unwrap();
        assert_eq!(&*out, b"hello");
    }

    #[test]
    fn gzip_round_trip() {
        let data = vec![7u8; 100_000];
        let packed = gz(&data);
        let out = decompress(&packed, false, u64::MAX).unwrap();
        assert_eq!(&*out, &data[..]);
    }

    #[test]
    fn gzip_members_and_padding() {
        let mut two = gz(b"one");
        two.extend(gz(b"two"));
        two.extend([0u8; 16]);
        let out = decompress(&two, false, u64::MAX).unwrap();
        assert_eq!(&*out, b"onetwo");
        // anything else after a member is an error
        let mut bad = gz(b"one");
        bad.extend(b"garbage");
        assert!(decompress(&bad, false, u64::MAX).is_err());
    }

    #[test]
    fn cap_is_enforced() {
        let data = vec![0u8; 1_000_000];
        let er = decompress(&gz(&data), false, 1000).unwrap_err();
        assert_eq!(er.code, "ETARLIMIT");
        assert!(decompress(&gz(&data), false, 1_000_000).is_ok());
    }
}
