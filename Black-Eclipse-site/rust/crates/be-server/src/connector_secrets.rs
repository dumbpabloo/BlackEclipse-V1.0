//! AES-256-GCM connector secret encryption compatible with
//! `src/lib/connectors/secrets.ts`.
//!
//! Payload format: `v1.<iv-b64>.<tag-b64>.<ct-b64>` with a 12-byte IV and a
//! 16-byte GCM tag. Key resolution matches the TS module: `CONNECTOR_SECRET_KEY`
//! (base64, 32 bytes), then a local `.connector-key` file generated on first
//! use. No external crypto crate is available in the offline dependency set, so
//! AES-256/GCM is implemented here and pinned by NIST vectors in unit tests.

#[cfg(not(windows))]
use std::io::Read;
use std::path::Path;
use std::sync::OnceLock;

pub const SECRET_ENV_VAR: &str = "CONNECTOR_SECRET_KEY";
pub const LOCAL_KEY_FILENAME: &str = ".connector-key";

const IV_BYTES: usize = 12;
const TAG_BYTES: usize = 16;
const KEY_BYTES: usize = 32;
const PREFIX: &str = "v1";

/* ------------------------------------------------------------ random */

pub(crate) fn random_bytes(n: usize) -> Result<Vec<u8>, String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Security::Cryptography::{
            BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        };
        let mut buf = vec![0u8; n];
        let status = unsafe {
            BCryptGenRandom(
                std::ptr::null_mut(),
                buf.as_mut_ptr(),
                n as u32,
                BCRYPT_USE_SYSTEM_PREFERRED_RNG,
            )
        };
        if status < 0 {
            return Err("Could not generate random bytes".to_string());
        }
        Ok(buf)
    }
    #[cfg(not(windows))]
    {
        let mut buf = vec![0u8; n];
        let mut file = std::fs::File::open("/dev/urandom")
            .map_err(|e| format!("Could not open /dev/urandom: {e}"))?;
        file.read_exact(&mut buf)
            .map_err(|e| format!("Could not read random bytes: {e}"))?;
        Ok(buf)
    }
}

/* ------------------------------------------------------------ base64 */

fn b64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

pub(crate) fn b64url_encode(bytes: &[u8]) -> String {
    b64_encode(bytes)
        .trim_end_matches('=')
        .replace('+', "-")
        .replace('/', "_")
}

fn b64_decode(input: &str) -> Result<Vec<u8>, String> {
    fn val(c: u8) -> Option<u8> {
        match c {
            b'A'..=b'Z' => Some(c - b'A'),
            b'a'..=b'z' => Some(c - b'a' + 26),
            b'0'..=b'9' => Some(c - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let cleaned: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    let mut out = Vec::with_capacity(cleaned.len() / 4 * 3);
    let mut i = 0usize;
    while i < cleaned.len() {
        let remaining = cleaned.len() - i;
        let take = remaining.min(4);
        let mut vals = [0u8; 4];
        let mut padded = 0usize;
        for j in 0..take {
            let c = cleaned[i + j];
            if c == b'=' {
                if j < 2 {
                    return Err("Invalid base64".to_string());
                }
                padded += 1;
                vals[j] = 0;
            } else {
                if padded > 0 {
                    return Err("Invalid base64".to_string());
                }
                vals[j] = val(c).ok_or_else(|| "Invalid base64".to_string())?;
            }
        }
        if take == 1 {
            return Err("Invalid base64".to_string());
        }
        let triple = ((vals[0] as u32) << 18)
            | ((vals[1] as u32) << 12)
            | ((vals[2] as u32) << 6)
            | vals[3] as u32;
        out.push(((triple >> 16) & 0xff) as u8);
        if take > 2 && padded < 2 {
            out.push(((triple >> 8) & 0xff) as u8);
        }
        if take > 3 && padded < 1 {
            out.push((triple & 0xff) as u8);
        }
        i += take;
    }
    Ok(out)
}

/* ------------------------------------------------------------ AES-256 */

fn gf_mul(mut a: u8, mut b: u8) -> u8 {
    let mut p = 0u8;
    for _ in 0..8 {
        if b & 1 != 0 {
            p ^= a;
        }
        let hi = a & 0x80;
        a <<= 1;
        if hi != 0 {
            a ^= 0x1b;
        }
        b >>= 1;
    }
    p
}

fn gf_pow(mut x: u8, mut exp: u32) -> u8 {
    let mut result = 1u8;
    while exp > 0 {
        if exp & 1 != 0 {
            result = gf_mul(result, x);
        }
        x = gf_mul(x, x);
        exp >>= 1;
    }
    result
}

fn sboxes() -> &'static ([u8; 256], [u8; 256]) {
    static BOXES: OnceLock<([u8; 256], [u8; 256])> = OnceLock::new();
    BOXES.get_or_init(|| {
        let mut s = [0u8; 256];
        let mut inv = [0u8; 256];
        for x in 0..256u32 {
            let xi = if x == 0 { 0 } else { gf_pow(x as u8, 254) };
            let rot = |n: u32| xi.rotate_left(n);
            let sbox = xi ^ rot(1) ^ rot(2) ^ rot(3) ^ rot(4) ^ 0x63;
            s[x as usize] = sbox;
            inv[sbox as usize] = x as u8;
        }
        (s, inv)
    })
}

fn sub_word(w: u32, sbox: &[u8; 256]) -> u32 {
    let b = w.to_be_bytes();
    u32::from_be_bytes([
        sbox[b[0] as usize],
        sbox[b[1] as usize],
        sbox[b[2] as usize],
        sbox[b[3] as usize],
    ])
}

fn expand_key(key: &[u8; 32]) -> [u8; 240] {
    const RCON: [u8; 7] = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40];
    let (sbox, _) = sboxes();
    let mut words = [0u32; 60];
    for i in 0..8 {
        words[i] = u32::from_be_bytes([
            key[4 * i],
            key[4 * i + 1],
            key[4 * i + 2],
            key[4 * i + 3],
        ]);
    }
    for i in 8..60 {
        let mut temp = words[i - 1];
        if i % 8 == 0 {
            temp = temp.rotate_left(8);
            temp = sub_word(temp, sbox);
            temp ^= (RCON[i / 8 - 1] as u32) << 24;
        } else if i % 8 == 4 {
            temp = sub_word(temp, sbox);
        }
        words[i] = words[i - 8] ^ temp;
    }
    let mut rk = [0u8; 240];
    for i in 0..60 {
        rk[4 * i..4 * i + 4].copy_from_slice(&words[i].to_be_bytes());
    }
    rk
}

fn add_round_key(state: &mut [u8; 16], rk: &[u8]) {
    for i in 0..16 {
        state[i] ^= rk[i];
    }
}

fn shift_rows(s: &mut [u8; 16]) {
    let old = *s;
    for r in 0..4usize {
        for c in 0..4usize {
            s[4 * c + r] = old[4 * ((c + r) % 4) + r];
        }
    }
}

fn mix_columns(s: &mut [u8; 16]) {
    for c in 0..4usize {
        let a0 = s[4 * c];
        let a1 = s[4 * c + 1];
        let a2 = s[4 * c + 2];
        let a3 = s[4 * c + 3];
        let t = a0 ^ a1 ^ a2 ^ a3;
        s[4 * c] = a0 ^ t ^ gf_mul(a0 ^ a1, 2);
        s[4 * c + 1] = a1 ^ t ^ gf_mul(a1 ^ a2, 2);
        s[4 * c + 2] = a2 ^ t ^ gf_mul(a2 ^ a3, 2);
        s[4 * c + 3] = a3 ^ t ^ gf_mul(a3 ^ a0, 2);
    }
}

fn aes256_encrypt_block(block: &[u8; 16], rk: &[u8; 240]) -> [u8; 16] {
    let (sbox, _) = sboxes();
    let mut s = *block;
    add_round_key(&mut s, &rk[0..16]);
    for round in 1..14usize {
        for b in s.iter_mut() {
            *b = sbox[*b as usize];
        }
        shift_rows(&mut s);
        mix_columns(&mut s);
        add_round_key(&mut s, &rk[round * 16..round * 16 + 16]);
    }
    for b in s.iter_mut() {
        *b = sbox[*b as usize];
    }
    shift_rows(&mut s);
    add_round_key(&mut s, &rk[14 * 16..15 * 16]);
    s
}

/* ------------------------------------------------------------ GCM */

fn inc32(block: &mut [u8; 16]) {
    let ctr = u32::from_be_bytes([block[12], block[13], block[14], block[15]]);
    block[12..16].copy_from_slice(&ctr.wrapping_add(1).to_be_bytes());
}

fn ghash_mul(x: u128, y: u128) -> u128 {
    let mut z = 0u128;
    let mut v = y;
    for i in 0..128 {
        if (x >> (127 - i)) & 1 != 0 {
            z ^= v;
        }
        let lsb = v & 1;
        v >>= 1;
        if lsb != 0 {
            v ^= 0xe1000000000000000000000000000000u128;
        }
    }
    z
}

fn ghash(h: u128, data: &[u8]) -> u128 {
    let mut y = 0u128;
    let mut offset = 0usize;
    while offset < data.len() {
        let mut block = [0u8; 16];
        let end = (offset + 16).min(data.len());
        block[..end - offset].copy_from_slice(&data[offset..end]);
        y = ghash_mul(y ^ u128::from_be_bytes(block), h);
        offset += 16;
    }
    y
}

fn gctr(rk: &[u8; 240], counter: &mut [u8; 16], input: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(input.len());
    let mut offset = 0usize;
    while offset < input.len() {
        let ks = aes256_encrypt_block(counter, rk);
        inc32(counter);
        let end = (offset + 16).min(input.len());
        for i in offset..end {
            out.push(input[i] ^ ks[i - offset]);
        }
        offset = end;
    }
    out
}

fn tag_for(rk: &[u8; 240], h: u128, j0: &[u8; 16], ciphertext: &[u8]) -> [u8; TAG_BYTES] {
    let mut ghash_input = Vec::with_capacity(ciphertext.len() + 32);
    ghash_input.extend_from_slice(ciphertext);
    let rem = ciphertext.len() % 16;
    if rem != 0 {
        ghash_input.resize(ciphertext.len() + (16 - rem), 0);
    }
    // len(A)=0 bits || len(C) bits
    ghash_input.extend_from_slice(&0u64.to_be_bytes());
    ghash_input.extend_from_slice(&((ciphertext.len() as u64) * 8).to_be_bytes());
    let s = ghash(h, &ghash_input);
    let e = u128::from_be_bytes(aes256_encrypt_block(j0, rk));
    (s ^ e).to_be_bytes()
}

/* ------------------------------------------------------------ public API */

pub fn encrypt_secret_with_key(plaintext: &str, key: &[u8; 32]) -> Result<String, String> {
    encrypt_with_iv(plaintext, key, &random_bytes(IV_BYTES)?)
}

fn encrypt_with_iv(plaintext: &str, key: &[u8; 32], iv: &[u8]) -> Result<String, String> {
    if iv.len() != IV_BYTES {
        return Err("IV must be 12 bytes".to_string());
    }
    let rk = expand_key(key);
    let h = u128::from_be_bytes(aes256_encrypt_block(&[0u8; 16], &rk));
    let mut j0 = [0u8; 16];
    j0[..IV_BYTES].copy_from_slice(iv);
    j0[15] = 1;
    let mut counter = j0;
    inc32(&mut counter);
    let ct = gctr(&rk, &mut counter, plaintext.as_bytes());
    let tag = tag_for(&rk, h, &j0, &ct);
    Ok(format!(
        "{PREFIX}.{}.{}.{}",
        b64_encode(iv),
        b64_encode(&tag),
        b64_encode(&ct)
    ))
}

pub fn decrypt_secret_with_key(payload: &str, key: &[u8; 32]) -> Result<String, String> {
    let parts: Vec<&str> = payload.split('.').collect();
    if parts.len() != 4 || parts[0] != PREFIX {
        return Err("Malformed secret payload".to_string());
    }
    let iv = b64_decode(parts[1]).map_err(|_| "Malformed secret payload".to_string())?;
    let tag = b64_decode(parts[2]).map_err(|_| "Malformed secret payload".to_string())?;
    let ct = b64_decode(parts[3]).map_err(|_| "Malformed secret payload".to_string())?;
    if iv.len() != IV_BYTES || tag.len() != TAG_BYTES {
        return Err("Malformed secret payload".to_string());
    }
    let rk = expand_key(key);
    let h = u128::from_be_bytes(aes256_encrypt_block(&[0u8; 16], &rk));
    let mut j0 = [0u8; 16];
    j0[..IV_BYTES].copy_from_slice(&iv);
    j0[15] = 1;
    let expected = tag_for(&rk, h, &j0, &ct);
    let mut diff = 0u8;
    for i in 0..TAG_BYTES {
        diff |= expected[i] ^ tag[i];
    }
    if diff != 0 {
        return Err("Could not decrypt secret (wrong key or tampered payload)".to_string());
    }
    let mut counter = j0;
    inc32(&mut counter);
    let pt = gctr(&rk, &mut counter, &ct);
    String::from_utf8(pt).map_err(|_| "Could not decrypt secret (wrong key or tampered payload)".to_string())
}

fn decode_key(raw: &str) -> Result<[u8; 32], String> {
    let bytes = b64_decode(raw.trim())?;
    if bytes.len() != KEY_BYTES {
        return Err(format!(
            "{SECRET_ENV_VAR} must be {KEY_BYTES} base64-encoded bytes"
        ));
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&bytes);
    Ok(key)
}

fn hosted_deployment() -> bool {
    ["VERCEL", "AWS_LAMBDA_FUNCTION_NAME", "NETLIFY"]
        .iter()
        .any(|k| std::env::var(k).ok().map(|v| !v.is_empty()).unwrap_or(false))
}

pub fn load_key() -> Result<[u8; 32], String> {
    if let Ok(env_key) = std::env::var(SECRET_ENV_VAR) {
        if !env_key.trim().is_empty() {
            return decode_key(&env_key);
        }
    }
    if hosted_deployment() {
        return Err(format!(
            "Hosted deployments must set {SECRET_ENV_VAR} (base64, 32 bytes) — instance-local keys are not stable"
        ));
    }
    let path = Path::new(LOCAL_KEY_FILENAME);
    if path.exists() {
        let raw = std::fs::read_to_string(path)
            .map_err(|_| format!("Could not read local key file at {}", path.display()))?;
        return decode_key(&raw);
    }
    let key_bytes = random_bytes(KEY_BYTES)?;
    let mut key = [0u8; 32];
    key.copy_from_slice(&key_bytes);
    std::fs::write(path, b64_encode(&key))
        .map_err(|e| format!("Could not write local key file at {}: {e}", path.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(key)
}

pub fn encrypt_secret(plaintext: &str) -> Result<String, String> {
    let key = load_key()?;
    encrypt_secret_with_key(plaintext, &key)
}

pub fn decrypt_secret(payload: &str) -> Result<String, String> {
    let key = load_key()?;
    decrypt_secret_with_key(payload, &key)
}

pub fn is_encrypted_payload(value: &str) -> bool {
    value.starts_with("v1.") && value.split('.').count() == 4
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nist_aes256_gcm_vector() {
        // NIST GCM test case: 256-bit zero key, zero IV, 16-byte zero plaintext.
        let key = [0u8; 32];
        let iv = [0u8; 12];
        let payload = encrypt_with_iv(&"0".repeat(16), &key, &iv).unwrap();
        let parts: Vec<&str> = payload.split('.').collect();
        assert_eq!(parts[0], "v1");
        // Plaintext is ASCII zeros, not zero bytes; verify with known AES-256 block too.
        let rk = expand_key(&key);
        let ct_block = aes256_encrypt_block(&[0u8; 16], &rk);
        assert_eq!(
            ct_block,
            [
                0xdc, 0x95, 0xc0, 0x78, 0xa2, 0x40, 0x89, 0x89, 0xad, 0x48, 0xa2, 0x14, 0x92, 0x84,
                0x20, 0x87
            ]
        );
        assert_eq!(b64_decode(parts[3]).unwrap().len(), 16);
        assert_eq!(b64_decode(parts[2]).unwrap().len(), 16);
    }

    #[test]
    fn nist_gcm_zero_plaintext_vector() {
        // NIST SP 800-38D Test Case 13 (AES-256-GCM, K=0, IV=0, P="", A=""):
        // C = "", T = 530f8afbc74536b9a963b4f1c4cb738b.
        let key = [0u8; 32];
        let rk = expand_key(&key);
        let h = u128::from_be_bytes(aes256_encrypt_block(&[0u8; 16], &rk));
        let mut j0 = [0u8; 16];
        j0[15] = 1;
        let tag = tag_for(&rk, h, &j0, &[]);
        let expected: [u8; 16] = [
            0x53, 0x0f, 0x8a, 0xfb, 0xc7, 0x45, 0x36, 0xb9, 0xa9, 0x63, 0xb4, 0xf1, 0xc4, 0xcb,
            0x73, 0x8b,
        ];
        assert_eq!(tag, expected);
    }

    #[test]
    fn nist_gcm_plaintext_vector_and_roundtrip() {
        // NIST Test Case 14: K=0, IV=0, P=16 zero bytes -> C=cea7403d..., T=d0d1c8a7...
        let key = [0u8; 32];
        let rk = expand_key(&key);
        let h = u128::from_be_bytes(aes256_encrypt_block(&[0u8; 16], &rk));
        let mut j0 = [0u8; 16];
        j0[15] = 1;
        let mut counter = j0;
        inc32(&mut counter);
        let ct = gctr(&rk, &mut counter, &[0u8; 16]);
        assert_eq!(
            ct,
            vec![
                0xce, 0xa7, 0x40, 0x3d, 0x4d, 0x60, 0x6b, 0x6e, 0x07, 0x4e, 0xc5, 0xd3, 0xba, 0xf3,
                0x9d, 0x18
            ]
        );
        let tag = tag_for(&rk, h, &j0, &ct);
        assert_eq!(
            tag,
            [
                0xd0, 0xd1, 0xc8, 0xa7, 0x99, 0x99, 0x6b, 0xf0, 0x26, 0x5b, 0x98, 0xb5, 0xd4, 0x8a,
                0xb9, 0x19
            ]
        );

        let key = [7u8; 32];
        let payload = encrypt_secret_with_key("hello — secret ✓", &key).unwrap();
        assert!(is_encrypted_payload(&payload));
        assert_eq!(
            decrypt_secret_with_key(&payload, &key).unwrap(),
            "hello — secret ✓"
        );
        assert!(decrypt_secret_with_key(&payload, &[8u8; 32]).is_err());
        let mut tampered = payload.clone();
        tampered.push('A');
        assert!(decrypt_secret_with_key(&tampered, &key).is_err());
        assert!(decrypt_secret_with_key("v1.a.b", &key).is_err());
    }

    #[test]
    fn base64_roundtrip_and_key_decoding() {
        for len in 0..40usize {
            let data: Vec<u8> = (0..len).map(|i| (i * 37) as u8).collect();
            let enc = b64_encode(&data);
            assert_eq!(b64_decode(&enc).unwrap(), data);
        }
        let key = [42u8; 32];
        let encoded = b64_encode(&key);
        assert_eq!(decode_key(&encoded).unwrap(), key);
        assert!(decode_key("AAAA").is_err());
    }
}
