//! Optional native Rust FFI core for musememory (T-511, Phase 1).
//!
//! Exposes a stable C ABI for:
//! - `muse_cosine_topk`: dense float32 cosine similarity top-k selection
//! - `muse_sha256`: FIPS 180-4 SHA-256 digest
//! - `muse_scan_secrets`: Phase 1b Vibeguard secret pattern scan (JSON array output)
//!
//! Pure std Rust with zero external crate dependencies so CI builds stay
//! deterministic and offline-capable across Linux, macOS, and Windows.

use std::cmp::Ordering;
use std::ffi::c_char;
use std::slice;

/// Compute top-k cosine similarity matches between `query` (length `dims`)
/// and `count` contiguous `dims`-length vectors in `vectors`.
///
/// Writes up to `min(k, count)` descending-score results into `out_idx` and
/// `out_score`, and returns the number of results written.
///
/// # Safety
/// Callers must ensure `query` points to `dims` readable floats, `vectors`
/// points to `count * dims` readable floats, and `out_idx`/`out_score` point
/// to at least `min(k, count)` writable elements.
#[no_mangle]
pub unsafe extern "C" fn muse_cosine_topk(
    query: *const f32,
    vectors: *const f32,
    count: u32,
    dims: u32,
    k: u32,
    out_idx: *mut u32,
    out_score: *mut f32,
) -> u32 {
    if query.is_null()
        || vectors.is_null()
        || out_idx.is_null()
        || out_score.is_null()
        || count == 0
        || dims == 0
        || k == 0
    {
        return 0;
    }

    let c = count as usize;
    let d = dims as usize;
    let k_n = (k as usize).min(c);
    let total_floats = match c.checked_mul(d) {
        Some(v) => v,
        None => return 0,
    };

    let q = slice::from_raw_parts(query, d);
    let mat = slice::from_raw_parts(vectors, total_floats);

    let mut q_norm_sq = 0.0_f64;
    for &qv in q {
        let val = qv as f64;
        q_norm_sq += val * val;
    }
    let q_norm = q_norm_sq.sqrt();

    let mut scored: Vec<(u32, f32)> = Vec::with_capacity(c);
    for idx in 0..c {
        let row = &mat[idx * d..(idx + 1) * d];
        let score = if q_norm == 0.0 {
            0.0_f32
        } else {
            let mut dot = 0.0_f64;
            let mut v_norm_sq = 0.0_f64;
            for i in 0..d {
                let qv = q[i] as f64;
                let vv = row[i] as f64;
                dot += qv * vv;
                v_norm_sq += vv * vv;
            }
            let v_norm = v_norm_sq.sqrt();
            if v_norm == 0.0 {
                0.0_f32
            } else {
                (dot / (q_norm * v_norm)) as f32
            }
        };
        scored.push((idx as u32, score));
    }

    // Partial sort for top-k descending score, ascending index tie-break.
    let cmp_desc = |a: &(u32, f32), b: &(u32, f32)| -> Ordering {
        b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0))
    };
    if k_n < scored.len() {
        scored.select_nth_unstable_by(k_n - 1, cmp_desc);
        scored.truncate(k_n);
    }
    scored.sort_unstable_by(cmp_desc);

    let out_i = slice::from_raw_parts_mut(out_idx, k_n);
    let out_s = slice::from_raw_parts_mut(out_score, k_n);
    for (pos, (idx, score)) in scored.iter().enumerate() {
        out_i[pos] = *idx;
        out_s[pos] = *score;
    }

    k_n as u32
}

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

fn sha256_bytes(input: &[u8]) -> [u8; 32] {
    let mut state: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];

    let bit_len = (input.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(input.len() + 72);
    padded.extend_from_slice(input);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = [0_u32; 64];
    for chunk in padded.chunks_exact(64) {
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = state;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
        state[5] = state[5].wrapping_add(f);
        state[6] = state[6].wrapping_add(g);
        state[7] = state[7].wrapping_add(h);
    }

    let mut out = [0_u8; 32];
    for (i, word) in state.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

/// Compute SHA-256 over `data[..len]` and write 32 digest bytes to `out`.
///
/// # Safety
/// `out` must point to at least 32 writable bytes. When `len > 0`, `data`
/// must point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn muse_sha256(data: *const u8, len: usize, out: *mut u8) {
    if out.is_null() {
        return;
    }
    let bytes = if len == 0 || data.is_null() {
        &[]
    } else {
        slice::from_raw_parts(data, len)
    };
    let digest = sha256_bytes(bytes);
    let out_slice = slice::from_raw_parts_mut(out, 32);
    out_slice.copy_from_slice(&digest);
}

fn is_alnum_dash_underscore(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'-'
}

fn is_alnum(b: u8) -> bool {
    b.is_ascii_alphanumeric()
}

fn is_alnum_underscore(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn scan_prefix_run(bytes: &[u8], prefix: &[u8], min_tail: usize, pred: fn(u8) -> bool) -> bool {
    let mut i = 0;
    while i + prefix.len() + min_tail <= bytes.len() {
        if &bytes[i..i + prefix.len()] == prefix {
            let start = i + prefix.len();
            let mut count = 0;
            while start + count < bytes.len() && pred(bytes[start + count]) {
                count += 1;
                if count >= min_tail {
                    return true;
                }
            }
        }
        i += 1;
    }
    false
}

fn match_openai_like(bytes: &[u8]) -> bool {
    let mut i = 0;
    while i + 3 < bytes.len() {
        if &bytes[i..i + 3] == b"sk-" {
            let mut pos = i + 3;
            for sub in [b"proj-".as_slice(), b"ant-".as_slice(), b"live-".as_slice()] {
                if bytes[pos..].starts_with(sub) {
                    pos += sub.len();
                    break;
                }
            }
            let mut count = 0;
            while pos + count < bytes.len() && is_alnum_dash_underscore(bytes[pos + count]) {
                count += 1;
                if count >= 20 {
                    return true;
                }
            }
        }
        i += 1;
    }
    false
}

fn match_github_token(bytes: &[u8]) -> bool {
    for prefix in [b"ghp_", b"gho_", b"ghu_", b"ghs_", b"ghr_"] {
        if scan_prefix_run(bytes, prefix, 36, is_alnum) {
            return true;
        }
    }
    scan_prefix_run(bytes, b"github_pat_", 50, is_alnum_underscore)
}

fn match_aws_access_key(bytes: &[u8]) -> bool {
    let prefixes = [b"AKIA", b"ABIA", b"ACCA", b"ASIA"];
    for i in 0..bytes.len() {
        if i > 0 && is_alnum_underscore(bytes[i - 1]) {
            continue;
        }
        for p in &prefixes {
            if bytes[i..].starts_with(*p) && i + 20 <= bytes.len() {
                let tail = &bytes[i + 4..i + 20];
                let after_ok = i + 20 == bytes.len() || !is_alnum_underscore(bytes[i + 20]);
                if after_ok && tail.iter().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit()) {
                    return true;
                }
            }
        }
    }
    false
}

fn match_private_key(text: &str) -> bool {
    let upper = text.to_ascii_uppercase();
    let Some(idx) = upper.find("-----BEGIN ") else {
        return false;
    };
    let tail = &upper[idx + "-----BEGIN ".len()..];
    tail.contains("PRIVATE KEY") || tail.starts_with("RSA KEY") || tail.starts_with("EC KEY")
}

fn match_slack_token(bytes: &[u8]) -> bool {
    for p in [b"xoxb-", b"xoxa-", b"xoxp-", b"xoxr-", b"xoxs-"] {
        let mut i = 0;
        while i + p.len() + 10 <= bytes.len() {
            let boundary_ok = i == 0 || !is_alnum_underscore(bytes[i - 1]);
            if boundary_ok && &bytes[i..i + p.len()] == p {
                let mut count = 0;
                while i + p.len() + count < bytes.len()
                    && (bytes[i + p.len() + count].is_ascii_alphanumeric()
                        || bytes[i + p.len() + count] == b'-')
                {
                    count += 1;
                }
                if count >= 10 {
                    return true;
                }
            }
            i += 1;
        }
    }
    false
}

fn match_db_conn_string(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    for scheme in ["postgres://", "postgresql://", "mysql://", "mongodb://", "redis://", "amqp://"] {
        if let Some(pos) = lower.find(scheme) {
            let rest = &lower[pos + scheme.len()..];
            if let Some(at_pos) = rest.find('@') {
                let auth = &rest[..at_pos];
                if auth.contains(':') && !auth.contains(char::is_whitespace) {
                    return true;
                }
            }
        }
    }
    false
}

fn match_generic_assignment(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    let keys = [
        "password",
        "passwd",
        "secret_key",
        "api_key",
        "apikey",
        "auth_token",
        "bearer_token",
        "private_key",
    ];
    for key in keys {
        let mut search_from = 0;
        while let Some(rel) = lower[search_from..].find(key) {
            let pos = search_from + rel + key.len();
            let rest = text[pos..].trim_start();
            if let Some(after_sep) = rest.strip_prefix(':').or_else(|| rest.strip_prefix('=')) {
                let val_trimmed = after_sep.trim_start().trim_start_matches(['\'', '"']);
                let val_len = val_trimmed
                    .chars()
                    .take_while(|c| !c.is_whitespace() && *c != '\'' && *c != '"')
                    .count();
                if val_len >= 8 {
                    return true;
                }
            }
            search_from = pos;
        }
    }
    false
}

fn scan_secret_rule_names(text: &str) -> Vec<&'static str> {
    let bytes = text.as_bytes();
    let mut hits = Vec::new();
    if match_openai_like(bytes) {
        hits.push("OpenAI / Anthropic / Generic AI API Key");
    }
    if match_github_token(bytes) {
        hits.push("GitHub Token");
    }
    if scan_prefix_run(bytes, b"npm_", 36, is_alnum) {
        hits.push("NPM Access Token");
    }
    if match_aws_access_key(bytes) {
        hits.push("AWS Access Key ID");
    }
    if match_private_key(text) {
        hits.push("Private Key Block");
    }
    if match_slack_token(bytes) {
        hits.push("Slack Token");
    }
    if match_db_conn_string(text) {
        hits.push("Database Connection String with Credentials");
    }
    if match_generic_assignment(text) {
        hits.push("Generic Credential Assignment");
    }
    hits
}

/// Phase 1b: Scan UTF-8 `data[..len]` for Vibeguard secret rules and write a
/// JSON string array (`["..."]`) into `out_json` (up to `cap - 1` bytes + NUL).
///
/// Returns the byte length of the serialized JSON array (excluding NUL). If the
/// return value is `>= cap`, the caller should reallocate `ret + 1` bytes and retry.
///
/// # Safety
/// `data` must point to `len` readable bytes when `len > 0`. `out_json` must
/// point to `cap` writable bytes when `cap > 0` and `out_json` is non-null.
#[no_mangle]
pub unsafe extern "C" fn muse_scan_secrets(
    data: *const u8,
    len: usize,
    out_json: *mut c_char,
    cap: usize,
) -> u32 {
    let bytes = if len == 0 || data.is_null() {
        &[]
    } else {
        slice::from_raw_parts(data, len)
    };
    let text = String::from_utf8_lossy(bytes);
    let matches = scan_secret_rule_names(&text);

    let mut json = String::from("[");
    for (idx, name) in matches.iter().enumerate() {
        if idx > 0 {
            json.push(',');
        }
        json.push('"');
        for ch in name.chars() {
            if ch == '"' || ch == '\\' {
                json.push('\\');
            }
            json.push(ch);
        }
        json.push('"');
    }
    json.push(']');

    let json_bytes = json.as_bytes();
    if !out_json.is_null() && cap > 0 {
        let copy_len = json_bytes.len().min(cap - 1);
        let dst = slice::from_raw_parts_mut(out_json as *mut u8, cap);
        dst[..copy_len].copy_from_slice(&json_bytes[..copy_len]);
        dst[copy_len] = 0;
    }

    json_bytes.len() as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_matches_nist_vectors() {
        let mut out = [0_u8; 32];
        unsafe {
            muse_sha256(std::ptr::null(), 0, out.as_mut_ptr());
        }
        let hex: String = out.iter().map(|b| format!("{:02x}", b)).collect();
        assert_eq!(
            hex,
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );

        let abc = b"abc";
        unsafe {
            muse_sha256(abc.as_ptr(), abc.len(), out.as_mut_ptr());
        }
        let hex_abc: String = out.iter().map(|b| format!("{:02x}", b)).collect();
        assert_eq!(
            hex_abc,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn cosine_topk_selects_and_orders_descending() {
        let query = [1.0_f32, 0.0, 0.0];
        let vectors = [
            0.0_f32, 1.0, 0.0, // 0.0
            0.6, 0.8, 0.0, // 0.6
            1.0, 0.0, 0.0, // 1.0
            -1.0, 0.0, 0.0, // -1.0
        ];
        let mut out_idx = [0_u32; 2];
        let mut out_score = [0.0_f32; 2];
        let written = unsafe {
            muse_cosine_topk(
                query.as_ptr(),
                vectors.as_ptr(),
                4,
                3,
                2,
                out_idx.as_mut_ptr(),
                out_score.as_mut_ptr(),
            )
        };
        assert_eq!(written, 2);
        assert_eq!(out_idx, [2, 1]);
        assert!((out_score[0] - 1.0).abs() < 1e-6);
        assert!((out_score[1] - 0.6).abs() < 1e-6);
    }

    #[test]
    fn scan_secrets_detects_synthetic_tokens() {
        let synthetic = format!("{}{}{}", "sk-", "proj-", "abcdefghijklmnopqrstuvwx");
        let mut buf = [0_i8; 256];
        let needed = unsafe {
            muse_scan_secrets(
                synthetic.as_ptr(),
                synthetic.len(),
                buf.as_mut_ptr(),
                buf.len(),
            )
        };
        assert!(needed > 2);
        let cstr = unsafe { std::ffi::CStr::from_ptr(buf.as_ptr()) };
        assert!(cstr.to_str().unwrap().contains("OpenAI / Anthropic / Generic AI API Key"));
    }
}
