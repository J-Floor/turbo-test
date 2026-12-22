use super::*;
use rsa::pkcs8::{EncodePrivateKey, EncodePublicKey};
use rsa::rand_core::SeedableRng;

fn run(name: &str, hash: &str, key: &[u8], data: &[u8], extra: &[u8]) -> Result<Output, String> {
    let request = Request {
        hash,
        key,
        data,
        extra,
        salt: 16,
    };
    operation(name, &request)
}

fn bytes(result: Result<Output, String>) -> Vec<u8> {
    match result {
        Ok(Output::Bytes(out)) => out,
        other => panic!("expected bytes, got {other:?}"),
    }
}

fn rsa_pair() -> (Vec<u8>, Vec<u8>) {
    let mut rng = rand_chacha::ChaCha20Rng::from_seed([3; 32]);
    let key = rsa::RsaPrivateKey::new(&mut rng, 2048).unwrap();
    let private = key.to_pkcs8_der().unwrap().as_bytes().to_vec();
    let public = key.to_public_key().to_public_key_der().unwrap();
    (private, public.as_bytes().to_vec())
}

#[test]
fn pss_signatures_verify_under_their_digest_only() {
    let (private, public) = rsa_pair();
    for hash in ["sha1", "sha256", "sha384", "sha512"] {
        let signature = bytes(run("pss-sign", hash, &private, b"message", &[]));
        let verify = |data: &[u8]| run("pss-verify", hash, &public, data, &signature);
        assert_eq!(verify(b"message"), Ok(Output::Verified(true)), "{hash}");
        assert_eq!(verify(b"changed"), Ok(Output::Verified(false)), "{hash}");
    }
    assert!(run("pss-sign", "md5", &private, b"message", &[]).is_err());
}

#[test]
fn oaep_opens_what_it_sealed_under_the_same_label() {
    let (private, public) = rsa_pair();
    for hash in ["sha1", "sha256", "sha384", "sha512"] {
        for label in [&b""[..], b"label"] {
            let sealed = bytes(run("oaep-encrypt", hash, &public, b"secret", label));
            let opened = run("oaep-decrypt", hash, &private, &sealed, label);
            assert_eq!(bytes(opened), b"secret", "{hash}");
            assert!(run("oaep-decrypt", hash, &private, &sealed, b"other").is_err());
        }
    }
    assert!(run("oaep-encrypt", "sha256", &public, b"secret", &[0xff]).is_err());
}

#[test]
fn pkcs1_signatures_verify_under_their_digest_only() {
    let (private, public) = rsa_pair();
    for hash in ["sha1", "sha256", "sha384", "sha512"] {
        let signature = bytes(run("pkcs1-sign", hash, &private, b"message", &[]));
        let verify = |data: &[u8]| run("pkcs1-verify", hash, &public, data, &signature);
        assert_eq!(verify(b"message"), Ok(Output::Verified(true)), "{hash}");
        assert_eq!(verify(b"changed"), Ok(Output::Verified(false)), "{hash}");
    }
}

#[test]
fn ec_operations_dispatch_to_the_curve_of_the_key() {
    for name in ["P-256", "P-384", "P-521"] {
        let private = bytes(run("ec-generate", "", name.as_bytes(), &[], &[]));
        assert_eq!(bytes(run("ec-private", "", &private, &[], &[])), private);
        let public = match Secret::from_pkcs8(&private).unwrap() {
            Secret::P256(key) => Public::P256(key.public_key()),
            Secret::P384(key) => Public::P384(key.public_key()),
            Secret::P521(key) => Public::P521(key.public_key()),
        };
        let public = public.der().unwrap();
        assert_eq!(bytes(run("ec-public", "", &public, &[], &[])), public);
        // the point ends the SPKI; a P-521 one is 133 bytes
        let width = match name {
            "P-256" => 32,
            "P-384" => 48,
            _ => 66,
        };
        let point = &public[public.len() - 2 * width - 1..];
        let built = run("ec-point", "", name.as_bytes(), point, &[]);
        assert_eq!(bytes(built), public);
        let signature = bytes(run("ec-sign", "sha256", &private, b"message", &[]));
        let valid = run("ec-verify", "sha256", &public, b"message", &signature);
        assert_eq!(valid, Ok(Output::Verified(true)), "{name}");
    }
    assert!(run("nothing", "", &[], &[], &[]).is_err());
}
