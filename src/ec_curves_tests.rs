use super::*;

fn hex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|index| u8::from_str_radix(&text[index..index + 2], 16).unwrap())
        .collect()
}

#[test]
fn every_curve_signs_and_verifies_with_every_digest() {
    for (name, width) in [("P-256", 32), ("P-384", 48), ("P-521", 66)] {
        let generated = Secret::generate(name).unwrap().der().unwrap();
        let secret = Secret::from_pkcs8(&generated).unwrap();
        assert_eq!(secret.der().unwrap(), generated, "{name}");
        let public = match &secret {
            Secret::P256(key) => Public::P256(key.public_key()),
            Secret::P384(key) => Public::P384(key.public_key()),
            Secret::P521(key) => Public::P521(key.public_key()),
        };
        let public = Public::from_spki(&public.der().unwrap()).unwrap();
        for hash in ["sha1", "sha224", "sha256", "sha384", "sha512"] {
            let signature = secret.sign(hash, b"message").unwrap();
            assert_eq!(signature.len(), 2 * width, "{name} {hash}");
            assert_eq!(public.verify(hash, b"message", &signature), Ok(true));
            assert_eq!(public.verify(hash, b"changed", &signature), Ok(false));
            assert_eq!(public.verify(hash, b"message", &[1, 2]), Ok(false));
        }
        assert!(secret.sign("md5", b"message").is_err());
        assert!(public.verify("md5", b"message", &[]).is_err());
    }
}

/// RFC 6979 appendix A.2.6: P-384 with SHA-384 over "sample".
#[test]
fn p384_signatures_match_the_rfc_6979_vector() {
    let scalar = hex("6b9d3dad2e1b8c1c05b19875b6659f4de23c3b667bf297ba9aa47740787137d896d5724e4c70a825f872c9ea60d2edf5");
    let secret = Secret::P384(p384::SecretKey::from_slice(&scalar).unwrap());
    let signature = secret.sign("sha384", b"sample").unwrap();
    assert_eq!(signature, hex("94edbb92a5ecb8aad4736e56c691916b3f88140666ce9fa73d64c4ea95ad133c81a648152e44acf96e36dd1e80fabe4699ef4aeb15f178cea1fe40db2603138f130e740a19624526203b6351d0a3a94fa329c145786e679e7b82c71a38628ac8"));
}

#[test]
fn keys_of_other_shapes_are_refused() {
    assert!(Secret::from_pkcs8(&[1, 2, 3]).is_err());
    assert!(Public::from_spki(&[1, 2, 3]).is_err());
    assert!(Secret::generate("P-192").is_err());
}

/// An SPKI for a P-256 point of any encoding.
fn p256_spki(point: &[u8]) -> Vec<u8> {
    let length = point.len() as u8;
    let mut der = vec![0x30, length + 24];
    der.extend(hex("301306072a8648ce3d020106082a8648ce3d030107"));
    der.extend([0x03, length + 1, 0x00]);
    der.extend_from_slice(point);
    der
}

#[test]
fn compact_points_are_refused_and_compressed_ones_taken() {
    let public = p256::SecretKey::from_slice(&[7; 32]).unwrap().public_key();
    let point = public.to_sec1_bytes();
    let x = &point[1..33];
    let compact = [&[5u8][..], x].concat();
    let compressed = [&[2 + (point[64] & 1)][..], x].concat();
    assert!(Public::from_point("P-256", &compressed).is_ok());
    assert!(Public::from_spki(&p256_spki(&compressed)).is_ok());
    assert!(compact_point(&p256_spki(&compact)));
    assert!(Public::from_point("P-256", &compact).is_err());
    assert!(Public::from_spki(&p256_spki(&compact)).is_err());
    assert!(Public::from_point("P-192", &compressed).is_err());
}
