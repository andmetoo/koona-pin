//! Koona Pin Commercial License (LICENSE-COMMERCIAL.md, see NOTICE.md in `commercial`).
//!
//! Sealed archives (NP-155): every archive is encrypted to the owner's X25519 public key, which is
//! all the app keeps. The private key lives in the bucket as `keys/<key-id>.json`, wrapped by a
//! passphrase through Argon2id, and is opened only to restore. The shape follows age
//! (age-encryption.org/v1) with Argon2id in place of scrypt:
//!
//! - **Key id:** the first 8 bytes of SHA-256 of the public key, as 16 hex digits.
//! - **File key:** 32 random bytes per archive, wrapped to the recipient: an ephemeral X25519 key,
//!   HKDF-SHA256 over the shared secret (salt: the ephemeral and the recipient's public keys), then
//!   XChaCha20-Poly1305 with a zero nonce, since the wrapping key is used once.
//! - **Header (112 bytes):** `KPA1`, version 1, key id (8), ephemeral public key (32), the wrapped
//!   file key (48), STREAM nonce prefix (19). It is authenticated by deriving the payload key with
//!   HKDF-SHA256 from the file key with the whole header as salt: a changed header byte fails the
//!   first chunk.
//! - **Payload:** STREAM (Hoang, Reyhanitabar, Rogaway, Vizár), byte for byte the `BE32` flavour of
//!   `aead::stream` that `chacha20poly1305` 0.10 had and 0.11 moved out to `aead-stream`: nonce =
//!   prefix (19) ‖ chunk counter (u32, big-endian) ‖ 1 for the last chunk else 0. Chunks are 64 KiB
//!   of plaintext plus a 16-byte tag; only the last may be shorter, an empty file is one empty last
//!   chunk, and an empty last chunk after a full one is refused.
//!
//! `seal` and `open` stream file to file through a temporary name beside the target, renamed only
//! when everything is written and, for `open`, every chunk including the last has verified; on any
//! failure the temporary file is removed, so a cut or changed archive never leaves plaintext.

use argon2::{Algorithm, Argon2, Params, Version};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use chacha20poly1305::aead::AeadInOut;
use chacha20poly1305::{Key, KeyInit, XChaCha20Poly1305, XNonce};
use hkdf::Hkdf;
use serde::{Deserialize, Serialize};
use sha2_v011::{Digest, Sha256};
use std::fmt;
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use x25519_dalek::{PublicKey as XPublic, StaticSecret};
use zeroize::Zeroizing;

const MAGIC: &[u8; 4] = b"KPA1";
const VERSION: u8 = 1;
const KEY_ID_LEN: usize = 8;
const PREFIX_LEN: usize = 19;
const TAG_LEN: usize = 16;
const WRAPPED_LEN: usize = 32 + TAG_LEN;
const HEADER_LEN: usize = 4 + 1 + KEY_ID_LEN + 32 + WRAPPED_LEN + PREFIX_LEN;
/// Plaintext bytes per chunk.
const CHUNK: usize = 64 * 1024;

const FILE_KEY_INFO: &[u8] = b"koonapin archive v1 file key";
const PAYLOAD_INFO: &[u8] = b"koonapin archive v1 payload";

/// The `format` of a `keys/<key-id>.json` file.
const KEY_FORMAT: &str = "koonapin-key/1";
const KDF_NAME: &str = "argon2id";
const SALT_LEN: usize = 16;

/// Argon2id for the passphrase: 64 MiB, 3 passes, one lane.
const PRODUCTION_KDF: KdfCost = KdfCost { memory_kib: 64 * 1024, iterations: 3, parallelism: 1 };
/// The largest cost a key file may ask for, so a changed file can't make restore take all memory.
const MAX_MEMORY_KIB: u32 = 1024 * 1024;
const MAX_ITERATIONS: u32 = 16;
const MAX_PARALLELISM: u32 = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct KdfCost {
    memory_kib: u32,
    iterations: u32,
    parallelism: u32,
}

/// The cost `wrap` uses: the production one, and a small one in debug tests where 64 MiB takes
/// seconds.
fn kdf_cost() -> KdfCost {
    #[cfg(test)]
    {
        tests::TEST_KDF
    }
    #[cfg(not(test))]
    {
        PRODUCTION_KDF
    }
}

/// What can go wrong; no variant carries key material or the passphrase.
#[derive(Debug)]
pub enum SealError {
    /// The passphrase does not open the private key (or the key file was changed).
    WrongPassphrase,
    /// The archive was sealed to another key: its header names `archive`, the key given is `key`.
    WrongKey { archive: String, key: String },
    /// A key file whose `id` is not the id of the public key it holds.
    KeyIdMismatch,
    /// A key file that is not one this version reads, or asks for a cost beyond the limits.
    BadKeyFile(&'static str),
    /// The file does not start with `KPA1`.
    NotAnArchive,
    /// A `KPA1` archive of a version this build does not know.
    UnsupportedVersion(u8),
    /// The archive is cut, reordered or changed.
    Damaged,
    /// The plaintext is beyond 2³² chunks (256 TiB).
    TooLarge,
    Io(io::Error),
}

impl fmt::Display for SealError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SealError::WrongPassphrase => write!(f, "wrong passphrase"),
            SealError::WrongKey { archive, key } => write!(f, "the archive is sealed to key {archive}, not {key}"),
            SealError::KeyIdMismatch => write!(f, "the key file's id does not match its key"),
            SealError::BadKeyFile(why) => write!(f, "unreadable key file: {why}"),
            SealError::NotAnArchive => write!(f, "not a Koona Pin archive"),
            SealError::UnsupportedVersion(v) => write!(f, "archive version {v} is not supported"),
            SealError::Damaged => write!(f, "the archive is damaged"),
            SealError::TooLarge => write!(f, "the file is too large to seal"),
            SealError::Io(e) => write!(f, "{e}"),
        }
    }
}

impl std::error::Error for SealError {}

impl From<io::Error> for SealError {
    fn from(e: io::Error) -> Self {
        SealError::Io(e)
    }
}

/// The key archives are sealed to. It is serialized as its base64 bytes; `id` follows from them.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct PublicKey {
    pub id: String,
    key: [u8; 32],
}

impl PublicKey {
    fn from_bytes(key: [u8; 32]) -> Self {
        PublicKey { id: hex(&key_id_bytes(&key)), key }
    }

    pub fn to_base64(&self) -> String {
        BASE64.encode(self.key)
    }

    pub fn from_base64(text: &str) -> Result<Self, SealError> {
        let bytes = BASE64.decode(text.trim()).map_err(|_| SealError::BadKeyFile("public key is not base64"))?;
        let key: [u8; 32] = bytes.try_into().map_err(|_| SealError::BadKeyFile("public key is not 32 bytes"))?;
        Ok(PublicKey::from_bytes(key))
    }
}

impl fmt::Debug for PublicKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PublicKey").field("id", &self.id).finish_non_exhaustive()
    }
}

impl TryFrom<String> for PublicKey {
    type Error = SealError;
    fn try_from(text: String) -> Result<Self, SealError> {
        PublicKey::from_base64(&text)
    }
}

impl From<PublicKey> for String {
    fn from(key: PublicKey) -> String {
        key.to_base64()
    }
}

/// The key that opens archives. Its bytes are zeroed on drop (`StaticSecret` does it) and never
/// printed.
pub struct PrivateKey {
    secret: StaticSecret,
    public: PublicKey,
}

impl PrivateKey {
    fn from_bytes(bytes: [u8; 32]) -> Self {
        let secret = StaticSecret::from(bytes);
        let public = PublicKey::from_bytes(XPublic::from(&secret).to_bytes());
        PrivateKey { secret, public }
    }

    pub fn public(&self) -> &PublicKey {
        &self.public
    }
}

impl fmt::Debug for PrivateKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PrivateKey").field("id", &self.public.id).finish_non_exhaustive()
    }
}

/// `keys/<key-id>.json` in the bucket: the public key and the private key sealed with a key
/// derived from the passphrase.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WrappedKey {
    /// `koonapin-key/1`.
    pub format: String,
    pub id: String,
    /// The public key, base64.
    pub public: String,
    pub kdf: Kdf,
    /// XChaCha20-Poly1305 nonce, base64 (24 bytes).
    pub nonce: String,
    /// The private key sealed with the passphrase's key, base64 (32 bytes and a 16-byte tag). The
    /// associated data is `format` and the public key's bytes.
    pub private: String,
}

/// The Argon2id parameters of a `WrappedKey`, written into it so they can rise later.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Kdf {
    /// `argon2id`.
    pub name: String,
    /// Argon2 version, 19 (0x13).
    pub version: u32,
    pub memory_kib: u32,
    pub iterations: u32,
    pub parallelism: u32,
    /// Base64, 16 bytes.
    pub salt: String,
}

/// A new key pair.
pub fn generate() -> (PublicKey, PrivateKey) {
    let mut bytes = Zeroizing::new([0u8; 32]);
    fill_random(&mut bytes[..]);
    let private = PrivateKey::from_bytes(*bytes);
    (private.public.clone(), private)
}

/// The private key sealed with `passphrase`, ready to be stored as `keys/<id>.json`.
pub fn wrap(private: &PrivateKey, public: &PublicKey, passphrase: &str) -> WrappedKey {
    wrap_with(private, public, passphrase, kdf_cost(), &mut fill_random)
}

fn wrap_with(
    private: &PrivateKey,
    public: &PublicKey,
    passphrase: &str,
    cost: KdfCost,
    random: &mut dyn FnMut(&mut [u8]),
) -> WrappedKey {
    assert!(private.public == *public, "wrap: the public key is not the private key's");
    let mut salt = [0u8; SALT_LEN];
    random(&mut salt);
    let mut nonce = [0u8; 24];
    random(&mut nonce);
    let key = passphrase_key(passphrase, &salt, cost).expect("the built-in Argon2id cost is valid");
    let mut sealed = private.secret.to_bytes().to_vec();
    XChaCha20Poly1305::new(&Key::from(*key))
        .encrypt_in_place(&XNonce::from(nonce), &key_aad(&public.key), &mut sealed)
        .expect("32 bytes always seal");
    WrappedKey {
        format: KEY_FORMAT.to_owned(),
        id: public.id.clone(),
        public: public.to_base64(),
        kdf: Kdf {
            name: KDF_NAME.to_owned(),
            version: 0x13,
            memory_kib: cost.memory_kib,
            iterations: cost.iterations,
            parallelism: cost.parallelism,
            salt: BASE64.encode(salt),
        },
        nonce: BASE64.encode(nonce),
        private: BASE64.encode(&sealed),
    }
}

/// The key pair from a key file and its passphrase. A wrong passphrase is `WrongPassphrase`; a
/// file whose id is not its public key's is refused before the passphrase is tried.
pub fn unwrap(wrapped: &WrappedKey, passphrase: &str) -> Result<(PublicKey, PrivateKey), SealError> {
    if wrapped.format != KEY_FORMAT {
        return Err(SealError::BadKeyFile("unknown format"));
    }
    let public = PublicKey::from_base64(&wrapped.public)?;
    if wrapped.id != public.id {
        return Err(SealError::KeyIdMismatch);
    }
    let kdf = &wrapped.kdf;
    if kdf.name != KDF_NAME || kdf.version != 0x13 {
        return Err(SealError::BadKeyFile("unknown key derivation"));
    }
    if kdf.memory_kib > MAX_MEMORY_KIB || kdf.iterations > MAX_ITERATIONS || kdf.parallelism > MAX_PARALLELISM {
        return Err(SealError::BadKeyFile("key derivation cost beyond the limits"));
    }
    let salt = decode_exact::<SALT_LEN>(&kdf.salt, "salt")?;
    let nonce = decode_exact::<24>(&wrapped.nonce, "nonce")?;
    let sealed = decode_exact::<WRAPPED_LEN>(&wrapped.private, "private key")?;
    let cost = KdfCost { memory_kib: kdf.memory_kib, iterations: kdf.iterations, parallelism: kdf.parallelism };
    let key = passphrase_key(passphrase, &salt, cost).ok_or(SealError::BadKeyFile("invalid key derivation cost"))?;
    let mut opened = Zeroizing::new(sealed.to_vec());
    XChaCha20Poly1305::new(&Key::from(*key))
        .decrypt_in_place(&XNonce::from(nonce), &key_aad(&public.key), &mut *opened)
        .map_err(|_| SealError::WrongPassphrase)?;
    let mut bytes = Zeroizing::new([0u8; 32]);
    bytes.copy_from_slice(&opened);
    let private = PrivateKey::from_bytes(*bytes);
    if private.public != public {
        return Err(SealError::KeyIdMismatch);
    }
    Ok((public, private))
}

/// The key id an archive is sealed to, from its header: which `keys/<id>.json` opens it.
pub fn key_id(sealed: &Path) -> Result<String, SealError> {
    let mut header = [0u8; HEADER_LEN];
    let n = read_full(&mut File::open(sealed)?, &mut header)?;
    check_header(&header[..n])?;
    Ok(hex(&header[5..5 + KEY_ID_LEN]))
}

/// `plain` sealed to `to` into `sealed`, streamed in 64 KiB chunks.
pub fn seal(to: &PublicKey, plain: &Path, sealed: &Path) -> Result<(), SealError> {
    seal_with(to, plain, sealed, &mut fill_random)
}

fn seal_with(to: &PublicKey, plain: &Path, sealed: &Path, random: &mut dyn FnMut(&mut [u8])) -> Result<(), SealError> {
    let mut ephemeral = Zeroizing::new([0u8; 32]);
    random(&mut ephemeral[..]);
    let mut file_key = Zeroizing::new([0u8; 32]);
    random(&mut file_key[..]);
    let mut prefix = [0u8; PREFIX_LEN];
    random(&mut prefix);

    let ephemeral = StaticSecret::from(*ephemeral);
    let ephemeral_public = XPublic::from(&ephemeral).to_bytes();
    let shared = ephemeral.diffie_hellman(&XPublic::from(to.key));
    if !shared.was_contributory() {
        // Only a low-order "public key" does this; none comes from `generate`.
        return Err(SealError::BadKeyFile("the public key is not a valid X25519 key"));
    }

    let mut header = [0u8; HEADER_LEN];
    header[..4].copy_from_slice(MAGIC);
    header[4] = VERSION;
    header[5..13].copy_from_slice(&key_id_bytes(&to.key));
    header[13..45].copy_from_slice(&ephemeral_public);
    let wrap_key = wrapping_key(shared.as_bytes(), &ephemeral_public, &to.key);
    let mut wrapped = file_key.to_vec();
    XChaCha20Poly1305::new(&Key::from(*wrap_key))
        .encrypt_in_place(&XNonce::default(), &header[..45], &mut wrapped)
        .expect("32 bytes always seal");
    header[45..93].copy_from_slice(&wrapped);
    header[93..].copy_from_slice(&prefix);

    let cipher = XChaCha20Poly1305::new(&Key::from(*payload_key(&file_key[..], &header)));
    let mut input = BufReader::new(File::open(plain)?);
    write_through_temporary(sealed, |out| {
        out.write_all(&header)?;
        let mut current = vec![0u8; CHUNK];
        let mut next = vec![0u8; CHUNK];
        let mut buffer = Vec::with_capacity(CHUNK + TAG_LEN);
        let mut n = read_full(&mut input, &mut current)?;
        let mut counter: u32 = 0;
        loop {
            let (last, m) = if n < CHUNK {
                (true, 0)
            } else {
                let m = read_full(&mut input, &mut next)?;
                (m == 0, m)
            };
            buffer.clear();
            buffer.extend_from_slice(&current[..n]);
            cipher
                .encrypt_in_place(&chunk_nonce(&prefix, counter, last), b"", &mut buffer)
                .map_err(|_| SealError::TooLarge)?;
            out.write_all(&buffer)?;
            if last {
                return Ok(());
            }
            std::mem::swap(&mut current, &mut next);
            n = m;
            counter = counter.checked_add(1).ok_or(SealError::TooLarge)?;
        }
    })
}

/// `sealed` opened with `with` into `plain`. Nothing appears at `plain` unless every chunk,
/// the last one included, verified.
pub fn open(with: &PrivateKey, sealed: &Path, plain: &Path) -> Result<(), SealError> {
    let mut input = BufReader::new(File::open(sealed)?);
    let mut header = [0u8; HEADER_LEN];
    let n = read_full(&mut input, &mut header)?;
    check_header(&header[..n])?;
    if header[5..13] != key_id_bytes(&with.public.key) {
        return Err(SealError::WrongKey { archive: hex(&header[5..13]), key: with.public.id.clone() });
    }
    let mut ephemeral_public = [0u8; 32];
    ephemeral_public.copy_from_slice(&header[13..45]);
    let shared = with.secret.diffie_hellman(&XPublic::from(ephemeral_public));
    if !shared.was_contributory() {
        return Err(SealError::Damaged);
    }
    let wrap_key = wrapping_key(shared.as_bytes(), &ephemeral_public, &with.public.key);
    let mut file_key = Zeroizing::new(header[45..93].to_vec());
    XChaCha20Poly1305::new(&Key::from(*wrap_key))
        .decrypt_in_place(&XNonce::default(), &header[..45], &mut *file_key)
        .map_err(|_| SealError::Damaged)?;
    let mut prefix = [0u8; PREFIX_LEN];
    prefix.copy_from_slice(&header[93..]);
    let cipher = XChaCha20Poly1305::new(&Key::from(*payload_key(&file_key[..], &header)));

    write_through_temporary(plain, |out| {
        let mut current = vec![0u8; CHUNK + TAG_LEN];
        let mut next = vec![0u8; CHUNK + TAG_LEN];
        let mut buffer = Vec::with_capacity(CHUNK + TAG_LEN);
        let mut n = read_full(&mut input, &mut current)?;
        let mut counter: u32 = 0;
        loop {
            if n < TAG_LEN {
                return Err(SealError::Damaged);
            }
            let (last, m) = if n < CHUNK + TAG_LEN {
                (true, 0)
            } else {
                let m = read_full(&mut input, &mut next)?;
                (m == 0, m)
            };
            if last && n == TAG_LEN && counter > 0 {
                // An empty last chunk after a full one: `seal` never writes it.
                return Err(SealError::Damaged);
            }
            buffer.clear();
            buffer.extend_from_slice(&current[..n]);
            cipher
                .decrypt_in_place(&chunk_nonce(&prefix, counter, last), b"", &mut buffer)
                .map_err(|_| SealError::Damaged)?;
            out.write_all(&buffer)?;
            if last {
                return Ok(());
            }
            std::mem::swap(&mut current, &mut next);
            n = m;
            counter = counter.checked_add(1).ok_or(SealError::Damaged)?;
        }
    })
}

fn check_header(header: &[u8]) -> Result<(), SealError> {
    if header.len() < 4 || &header[..4] != MAGIC {
        return Err(SealError::NotAnArchive);
    }
    if header.len() < 5 {
        return Err(SealError::Damaged);
    }
    if header[4] != VERSION {
        return Err(SealError::UnsupportedVersion(header[4]));
    }
    if header.len() < HEADER_LEN {
        return Err(SealError::Damaged);
    }
    Ok(())
}

fn key_id_bytes(public: &[u8; 32]) -> [u8; KEY_ID_LEN] {
    let digest = Sha256::digest(public);
    let mut id = [0u8; KEY_ID_LEN];
    id.copy_from_slice(&digest[..KEY_ID_LEN]);
    id
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn wrapping_key(shared: &[u8; 32], ephemeral: &[u8; 32], recipient: &[u8; 32]) -> Zeroizing<[u8; 32]> {
    let mut salt = [0u8; 64];
    salt[..32].copy_from_slice(ephemeral);
    salt[32..].copy_from_slice(recipient);
    hkdf_sha256(&salt, shared, FILE_KEY_INFO)
}

fn payload_key(file_key: &[u8], header: &[u8; HEADER_LEN]) -> Zeroizing<[u8; 32]> {
    hkdf_sha256(header, file_key, PAYLOAD_INFO)
}

fn hkdf_sha256(salt: &[u8], ikm: &[u8], info: &[u8]) -> Zeroizing<[u8; 32]> {
    let mut okm = Zeroizing::new([0u8; 32]);
    Hkdf::<Sha256>::new(Some(salt), ikm).expand(info, &mut okm[..]).expect("32 bytes is a valid HKDF-SHA256 length");
    okm
}

fn chunk_nonce(prefix: &[u8; PREFIX_LEN], counter: u32, last: bool) -> XNonce {
    let mut nonce = [0u8; 24];
    nonce[..PREFIX_LEN].copy_from_slice(prefix);
    nonce[PREFIX_LEN..PREFIX_LEN + 4].copy_from_slice(&counter.to_be_bytes());
    nonce[23] = u8::from(last);
    XNonce::from(nonce)
}

fn key_aad(public: &[u8; 32]) -> Vec<u8> {
    let mut aad = KEY_FORMAT.as_bytes().to_vec();
    aad.extend_from_slice(public);
    aad
}

fn passphrase_key(passphrase: &str, salt: &[u8], cost: KdfCost) -> Option<Zeroizing<[u8; 32]>> {
    let params = Params::new(cost.memory_kib, cost.iterations, cost.parallelism, Some(32)).ok()?;
    let mut key = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(passphrase.as_bytes(), salt, &mut key[..])
        .ok()?;
    Some(key)
}

fn decode_exact<const N: usize>(text: &str, what: &'static str) -> Result<[u8; N], SealError> {
    let bytes = BASE64.decode(text).map_err(|_| SealError::BadKeyFile(what))?;
    bytes.try_into().map_err(|_| SealError::BadKeyFile(what))
}

/// The system's random source, as `ring` reads it for the plan's signatures. It does not fail on
/// any platform the app runs on; if it ever did, no key or archive could be made safely.
fn fill_random(out: &mut [u8]) {
    use ring::rand::{SecureRandom, SystemRandom};
    SystemRandom::new().fill(out).expect("the system random source failed");
}

/// Reads until `buf` is full or the input ends; how many bytes were read.
fn read_full(input: &mut impl Read, buf: &mut [u8]) -> io::Result<usize> {
    let mut filled = 0;
    while filled < buf.len() {
        match input.read(&mut buf[filled..]) {
            Ok(0) => break,
            Ok(n) => filled += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(filled)
}

/// Writes `target` through `.<name>.<uuid>.tmp` beside it: renamed over `target` when `write`
/// succeeds and the data is on disk, removed on any failure.
fn write_through_temporary(
    target: &Path,
    write: impl FnOnce(&mut BufWriter<File>) -> Result<(), SealError>,
) -> Result<(), SealError> {
    let name = target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let temporary: PathBuf = target.with_file_name(format!(".{name}.{}.tmp", uuid::Uuid::new_v4().simple()));
    let result = (|| {
        let mut out = BufWriter::new(File::create(&temporary)?);
        write(&mut out)?;
        let file = out.into_inner().map_err(|e| e.into_error())?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temporary, target)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Argon2id small enough for debug tests; the production cost is checked by value below and
    /// run once by an ignored test.
    pub(super) const TEST_KDF: KdfCost = KdfCost { memory_kib: 64, iterations: 1, parallelism: 1 };

    struct Folder(PathBuf);

    impl Folder {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!("koonapin-seal-{name}-{}", uuid::Uuid::new_v4().simple()));
            fs::create_dir_all(&path).unwrap();
            Folder(path)
        }

        fn file(&self, name: &str) -> PathBuf {
            self.0.join(name)
        }

        /// The names in the folder, so a test sees any output or temporary file left behind.
        fn names(&self) -> Vec<String> {
            let mut names: Vec<String> =
                fs::read_dir(&self.0).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
            names.sort();
            names
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    /// Deterministic bytes: a counter through SHA-256, so test vectors stay fixed.
    fn counter_random(seed: u8) -> impl FnMut(&mut [u8]) {
        let mut n: u64 = 0;
        move |out: &mut [u8]| {
            for chunk in out.chunks_mut(32) {
                let digest = Sha256::digest([&[seed][..], &n.to_be_bytes()].concat());
                chunk.copy_from_slice(&digest[..chunk.len()]);
                n += 1;
            }
        }
    }

    fn pattern(len: usize) -> Vec<u8> {
        (0..len).map(|i| (i * 31 % 251) as u8).collect()
    }

    fn round_trip(len: usize) {
        let folder = Folder::new("round");
        let (public, private) = generate();
        let data = pattern(len);
        fs::write(folder.file("plain"), &data).unwrap();
        seal(&public, &folder.file("plain"), &folder.file("a.kpa")).unwrap();
        let chunks = len.div_ceil(CHUNK).max(1);
        assert_eq!(fs::metadata(folder.file("a.kpa")).unwrap().len() as usize, HEADER_LEN + len + chunks * TAG_LEN);
        open(&private, &folder.file("a.kpa"), &folder.file("out")).unwrap();
        assert_eq!(fs::read(folder.file("out")).unwrap(), data);
        assert_eq!(key_id(&folder.file("a.kpa")).unwrap(), public.id);
        assert_eq!(folder.names(), ["a.kpa", "out", "plain"]);
    }

    #[test]
    fn an_empty_file_round_trips() {
        round_trip(0);
    }

    #[test]
    fn one_chunk_round_trips() {
        round_trip(1000);
    }

    #[test]
    fn an_exact_chunk_boundary_round_trips() {
        round_trip(CHUNK);
        round_trip(2 * CHUNK);
    }

    #[test]
    fn many_chunks_round_trip() {
        round_trip(5 * CHUNK + 17);
    }

    /// Seals `len` bytes, changes the sealed bytes with `damage`, and expects `open` to fail with
    /// no output and no temporary file left.
    fn refused(len: usize, damage: impl FnOnce(&mut Vec<u8>)) -> SealError {
        let folder = Folder::new("damage");
        let (public, private) = generate();
        fs::write(folder.file("plain"), pattern(len)).unwrap();
        seal(&public, &folder.file("plain"), &folder.file("a.kpa")).unwrap();
        let mut bytes = fs::read(folder.file("a.kpa")).unwrap();
        damage(&mut bytes);
        fs::write(folder.file("a.kpa"), &bytes).unwrap();
        let error = open(&private, &folder.file("a.kpa"), &folder.file("out")).unwrap_err();
        assert_eq!(folder.names(), ["a.kpa", "plain"], "{error}");
        error
    }

    #[test]
    fn a_cut_archive_fails_and_leaves_nothing() {
        let full = HEADER_LEN + 3 * (CHUNK + TAG_LEN);
        // Cut inside the last chunk, at a chunk boundary, inside the header, and after the header.
        assert!(matches!(refused(3 * CHUNK, |b| b.truncate(b.len() - 1)), SealError::Damaged));
        assert!(matches!(refused(3 * CHUNK, |b| b.truncate(full - (CHUNK + TAG_LEN))), SealError::Damaged));
        assert!(matches!(refused(3 * CHUNK, |b| b.truncate(HEADER_LEN - 1)), SealError::Damaged));
        assert!(matches!(refused(3 * CHUNK, |b| b.truncate(HEADER_LEN)), SealError::Damaged));
        assert!(matches!(refused(0, |b| b.truncate(HEADER_LEN + TAG_LEN - 1)), SealError::Damaged));
    }

    #[test]
    fn extra_bytes_after_the_last_chunk_fail() {
        assert!(matches!(refused(100, |b| b.push(0)), SealError::Damaged));
        // An empty "last" chunk appended after a full last one.
        assert!(matches!(refused(CHUNK, |b| b.extend_from_slice(&[0; TAG_LEN])), SealError::Damaged));
    }

    #[test]
    fn a_flipped_bit_anywhere_fails() {
        let len = 2 * CHUNK + 5;
        let total = HEADER_LEN + len + 3 * TAG_LEN;
        // Every header byte past the magic and version, then payload bytes in every chunk.
        let mut positions: Vec<usize> = (5..HEADER_LEN).collect();
        positions.extend([HEADER_LEN, HEADER_LEN + CHUNK + TAG_LEN - 1, HEADER_LEN + CHUNK + TAG_LEN + 7, total - 1]);
        for at in positions {
            let error = refused(len, |b| b[at] ^= 0x04);
            assert!(matches!(error, SealError::Damaged | SealError::WrongKey { .. }), "byte {at}: {error}");
        }
    }

    #[test]
    fn swapped_chunks_fail() {
        let error = refused(3 * CHUNK, |b| {
            let a = HEADER_LEN..HEADER_LEN + CHUNK + TAG_LEN;
            let first: Vec<u8> = b[a.clone()].to_vec();
            let second: Vec<u8> = b[a.end..a.end + CHUNK + TAG_LEN].to_vec();
            b[a.clone()].copy_from_slice(&second);
            b[a.end..a.end + CHUNK + TAG_LEN].copy_from_slice(&first);
        });
        assert!(matches!(error, SealError::Damaged));
    }

    #[test]
    fn a_header_that_is_not_kpa1_fails() {
        assert!(matches!(refused(10, |b| b[0] = b'X'), SealError::NotAnArchive));
        assert!(matches!(refused(10, |b| b.truncate(2)), SealError::NotAnArchive));
        assert!(matches!(refused(10, |b| b[4] = 2), SealError::UnsupportedVersion(2)));
    }

    #[test]
    fn an_existing_output_stays_when_open_fails() {
        let folder = Folder::new("existing");
        let (public, private) = generate();
        fs::write(folder.file("plain"), b"new").unwrap();
        seal(&public, &folder.file("plain"), &folder.file("a.kpa")).unwrap();
        let mut bytes = fs::read(folder.file("a.kpa")).unwrap();
        *bytes.last_mut().unwrap() ^= 1;
        fs::write(folder.file("a.kpa"), &bytes).unwrap();
        fs::write(folder.file("out"), b"old").unwrap();
        assert!(open(&private, &folder.file("a.kpa"), &folder.file("out")).is_err());
        assert_eq!(fs::read(folder.file("out")).unwrap(), b"old");
        assert_eq!(folder.names(), ["a.kpa", "out", "plain"]);
    }

    #[test]
    fn another_key_is_told_apart() {
        let folder = Folder::new("other");
        let (public, _) = generate();
        let (_, other) = generate();
        fs::write(folder.file("plain"), b"x").unwrap();
        seal(&public, &folder.file("plain"), &folder.file("a.kpa")).unwrap();
        match open(&other, &folder.file("a.kpa"), &folder.file("out")).unwrap_err() {
            SealError::WrongKey { archive, key } => {
                assert_eq!(archive, public.id);
                assert_eq!(key, other.public().id);
            }
            error => panic!("{error}"),
        }
        assert_eq!(folder.names(), ["a.kpa", "plain"]);
    }

    #[test]
    fn a_wrapped_key_round_trips_through_json() {
        let (public, private) = generate();
        let wrapped = wrap(&private, &public, "correct horse");
        assert_eq!(wrapped.id, public.id);
        let json = serde_json::to_string(&wrapped).unwrap();
        let (public_again, private_again) = unwrap(&serde_json::from_str(&json).unwrap(), "correct horse").unwrap();
        assert_eq!(public_again, public);
        assert_eq!(private_again.secret.to_bytes(), private.secret.to_bytes());
    }

    #[test]
    fn a_wrong_passphrase_is_its_own_error() {
        let (public, private) = generate();
        let wrapped = wrap(&private, &public, "correct horse");
        assert!(matches!(unwrap(&wrapped, "correct hors"), Err(SealError::WrongPassphrase)));
        assert!(matches!(unwrap(&wrapped, ""), Err(SealError::WrongPassphrase)));
    }

    #[test]
    fn a_wrapped_key_for_another_key_id_is_refused() {
        let (public, private) = generate();
        let (other, _) = generate();
        let mut wrapped = wrap(&private, &public, "pass");
        wrapped.id = other.id.clone();
        assert!(matches!(unwrap(&wrapped, "pass"), Err(SealError::KeyIdMismatch)));
        // Another key's public key and id with this private key: its seal is bound to the key.
        let mut swapped = wrap(&private, &public, "pass");
        swapped.id = other.id.clone();
        swapped.public = other.to_base64();
        assert!(unwrap(&swapped, "pass").is_err());
    }

    #[test]
    fn a_key_file_beyond_the_limits_is_refused() {
        let (public, private) = generate();
        let mut wrapped = wrap(&private, &public, "pass");
        wrapped.kdf.memory_kib = MAX_MEMORY_KIB + 1;
        assert!(matches!(unwrap(&wrapped, "pass"), Err(SealError::BadKeyFile(_))));
        let mut wrapped = wrap(&private, &public, "pass");
        wrapped.format = "koonapin-key/2".into();
        assert!(matches!(unwrap(&wrapped, "pass"), Err(SealError::BadKeyFile(_))));
    }

    #[test]
    fn debug_never_prints_key_bytes() {
        let (public, private) = generate();
        let printed = format!("{private:?} {public:?}");
        assert!(printed.contains(&public.id));
        assert!(!printed.contains(&public.to_base64()));
        assert!(!printed.contains(&BASE64.encode(private.secret.to_bytes())));
        assert!(!printed.contains(&hex(&private.secret.to_bytes())));
    }

    #[test]
    fn a_public_key_serializes_as_base64_and_checks_its_id() {
        let (public, _) = generate();
        let json = serde_json::to_string(&public).unwrap();
        assert_eq!(json, format!("\"{}\"", public.to_base64()));
        assert_eq!(serde_json::from_str::<PublicKey>(&json).unwrap(), public);
        assert!(serde_json::from_str::<PublicKey>("\"AAAA\"").is_err());
    }

    #[test]
    fn the_production_cost_is_64_mib_3_passes_1_lane() {
        assert_eq!(PRODUCTION_KDF, KdfCost { memory_kib: 65536, iterations: 3, parallelism: 1 });
    }

    /// The production cost once, end to end (slow in a debug build).
    #[test]
    #[ignore]
    fn the_production_cost_wraps_and_unwraps() {
        let (public, private) = generate();
        let wrapped = wrap_with(&private, &public, "pass", PRODUCTION_KDF, &mut fill_random);
        assert_eq!(wrapped.kdf.memory_kib, 65536);
        assert!(unwrap(&wrapped, "pass").is_ok());
        assert!(matches!(unwrap(&wrapped, "pas"), Err(SealError::WrongPassphrase)));
    }

    /// The fixed key of the test vectors.
    fn vector_key() -> PrivateKey {
        let mut bytes = [0u8; 32];
        counter_random(1)(&mut bytes);
        PrivateKey::from_bytes(bytes)
    }

    const VECTOR_PLAIN: &[u8] = b"Koona Pin archive test vector\n";
    const VECTOR_SEALED: &str = concat!(
        "4b5041310121170a2abdd3c3451ac472f23e31057421f942932fabad0c5b268481dcc1ef3dad23a217096f1b041d47",
        "840082748785c4557138800b7c4811c18f9e7696fa9cb977695044b70ea828ac455c9345b25c92c2ef04d5260e1e35",
        "50170f18924a7a6c4c8aee98b9a78c78614ba883fba1e8ba816f69ca46b958e328dc9b4557432b909faf69c94b5dfbd7",
        "07e3044fe1efdafba559920e972a52c6",
    );

    /// Pins the format: the sealed bytes of a fixed key, fixed randomness and a small file, and
    /// that those bytes open. A change here breaks every archive already in a bucket.
    #[test]
    fn the_format_is_pinned_by_a_test_vector() {
        let folder = Folder::new("vector");
        let private = vector_key();
        fs::write(folder.file("plain"), VECTOR_PLAIN).unwrap();
        seal_with(private.public(), &folder.file("plain"), &folder.file("a.kpa"), &mut counter_random(2)).unwrap();
        let sealed = fs::read(folder.file("a.kpa")).unwrap();
        assert_eq!(hex(&sealed), VECTOR_SEALED);

        fs::write(folder.file("b.kpa"), decode_hex(VECTOR_SEALED)).unwrap();
        open(&private, &folder.file("b.kpa"), &folder.file("out")).unwrap();
        assert_eq!(fs::read(folder.file("out")).unwrap(), VECTOR_PLAIN);
        assert_eq!(&sealed[..4], b"KPA1");
        assert_eq!(sealed.len(), HEADER_LEN + VECTOR_PLAIN.len() + TAG_LEN);
    }

    const VECTOR_KEY_FILE: &str = concat!(
        r#"{"format":"koonapin-key/1","id":"21170a2abdd3c345","public":"ActHm6+YtQWV1ZWcmitvKwVEbxGkik+Ow6VQE6+GQjw=","#,
        r#""kdf":{"name":"argon2id","version":19,"memory_kib":64,"iterations":1,"parallelism":1,"salt":"3EyGad8SgxjFeQxBTIcMxw=="},"#,
        r#""nonce":"P0RqfEFFsfB66i6DFybT08amqsUJ9AIk","#,
        r#""private":"63IOPteewZP+dzAGvu+WfC8uJlukwouM0DScHM6UcA42SjIBQcY8mbb7N5tMG0gP"}"#,
    );

    /// Pins the key file: the JSON for the fixed key under fixed randomness, and that it opens.
    #[test]
    fn the_key_file_is_pinned_by_a_test_vector() {
        let private = vector_key();
        let wrapped = wrap_with(&private, private.public(), "test vector", TEST_KDF, &mut counter_random(3));
        assert_eq!(serde_json::to_string(&wrapped).unwrap(), VECTOR_KEY_FILE);
        let (public, opened) = unwrap(&serde_json::from_str(VECTOR_KEY_FILE).unwrap(), "test vector").unwrap();
        assert_eq!(public, *private.public());
        assert_eq!(opened.secret.to_bytes(), private.secret.to_bytes());
    }

    fn decode_hex(text: &str) -> Vec<u8> {
        (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap()).collect()
    }
}
