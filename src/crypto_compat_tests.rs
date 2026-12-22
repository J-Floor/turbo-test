use super::*;
#[test]
fn keyed_algorithms_and_kdf_bounds_reject_unsupported_requests() {
    assert!(keyed_digest("sha3-256", b"message").is_err());
    assert!(pbkdf2_digest("sha1", b"password", b"salt", 0, 20).is_err());
    assert!(pbkdf2_digest("sha1", b"password", b"salt", 1, 0).is_err());
    assert!(pbkdf2_digest("sha1", b"password", b"salt", 1, 1_048_577).is_err());
    assert_eq!(hmac_digest("sha1", b"key", b"message").unwrap().len(), 20);
}

#[test]
fn pbkdf2_checks_total_block_work_without_deriving() {
    assert!(validate_pbkdf2(1_000_000, 20, 20).is_ok());
    assert!(validate_pbkdf2(500_000, 40, 20).is_ok());
    assert!(validate_pbkdf2(1_000_001, 20, 20).is_err());
    assert!(validate_pbkdf2(500_001, 21, 20).is_err());
    assert!(validate_pbkdf2(u32::MAX, 1_048_576, 20).is_err());
}

#[test]
fn pbkdf2_sha256_vectors_and_digest_specific_work_bounds() {
    for (iterations, length, expected) in [
        (
            1,
            32,
            "120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b",
        ),
        (
            2,
            32,
            "ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43",
        ),
        (
            4096,
            40,
            "c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134af7ad98c1b458ce3f",
        ),
    ] {
        let result = pbkdf2_digest("sha256", b"password", b"salt", iterations, length).unwrap();
        let actual: String = result.iter().map(|byte| format!("{byte:02x}")).collect();
        assert_eq!(actual, expected);
    }
    assert!(validate_pbkdf2(1_000_000, 32, 32).is_ok());
    assert!(validate_pbkdf2(500_000, 64, 32).is_ok());
    assert!(validate_pbkdf2(500_001, 33, 32).is_err());
    assert!(validate_pbkdf2(u32::MAX, 1_048_576, 32).is_err());
    assert!(validate_pbkdf2(1, 32, 0).is_err());
    assert!(pbkdf2_digest("sha256", b"p", b"s", 1, 1_048_577).is_err());
    assert!(pbkdf2_digest("sha256", b"p", b"s", 500_001, 33).is_err());
    assert!(pbkdf2_digest("sha3-256", b"p", b"s", 1, 32).is_err());
}

#[test]
fn pbkdf2_normalizes_long_passwords_and_allows_empty_secrets() {
    for (password, salt, iterations, length, expected) in [
        (
            vec![b'x'; 80],
            b"salt".to_vec(),
            2,
            40,
            "6e9b06a8e25bb1d0fe2639aca59ae98d7b7a71445e557c5cd72c2daaaffc54c6737f3ccf19e08bda",
        ),
        (
            vec![],
            vec![],
            1,
            32,
            "f7ce0b653d2d72a4108cf5abe912ffdd777616dbbb27a70e8204f3ae2d0f6fad",
        ),
    ] {
        let result = pbkdf2_digest("sha256", &password, &salt, iterations, length).unwrap();
        let actual: String = result.iter().map(|byte| format!("{byte:02x}")).collect();
        assert_eq!(actual, expected);
    }
}

#[test]
fn md5_digest_hmac_and_kdf_vectors() {
    assert_eq!(
        keyed_digest("md5", b"abc").unwrap(),
        [
            0x90, 0x01, 0x50, 0x98, 0x3c, 0xd2, 0x4f, 0xb0, 0xd6, 0x96, 0x3f, 0x7d, 0x28, 0xe1,
            0x7f, 0x72
        ]
    );
    let derived = pbkdf2_digest("md5", b"password", b"salt", 2, 20).unwrap();
    let actual: String = derived.iter().map(|byte| format!("{byte:02x}")).collect();
    assert_eq!(actual, "042407b552be345ad6eee2cf2f7ed01dd9662d8f");
    assert!(validate_pbkdf2(500_000, 32, 16).is_ok());
    assert!(pbkdf2_digest("md5", b"p", b"s", 500_001, 17).is_err());
}

#[test]
fn scrypt_rfc7914_vectors() {
    let v1 = scrypt_digest(b"", b"", 64, 16, 1, 1, 32 * 1024 * 1024).unwrap();
    let hex1: String = v1.iter().map(|b| format!("{b:02x}")).collect();
    assert_eq!(
        hex1,
        "77d6576238657b203b19ca42c18a0497f16b4844e3074ae8dfdffa3fede21442fcd0069ded0948f8326a753a0fc81f17e8d3e0fb2e0d3628cf35e20c38d18906"
    );
    let v2 = scrypt_digest(b"password", b"NaCl", 64, 1024, 8, 16, 32 * 1024 * 1024).unwrap();
    let hex2: String = v2.iter().map(|b| format!("{b:02x}")).collect();
    assert_eq!(
        hex2,
        "fdbabe1c9d3472007856e7190d01e9fe7c6ad7cbc8237830e77376634b3731622eaf30d92e22a3886ff109279d9830dac727afb94a83ee6d8360cbdfa2cc0640"
    );
    assert!(scrypt_digest(b"p", b"s", 0, 16, 1, 1, 32 * 1024 * 1024)
        .unwrap()
        .is_empty());
    assert!(scrypt_digest(b"p", b"s", 32, 3, 1, 1, 32 * 1024 * 1024).is_err());
    assert!(scrypt_digest(b"p", b"s", 32, 16384, 8, 1, 1024).is_err());
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// RFC 4231 case 6: a key longer than SHA-512's 128-byte block is hashed first.
#[test]
fn hmac_sha2_uses_each_digest_block_length() {
    let data = b"Test Using Larger Than Block-Size Key - Hash Key First";
    for (name, expected) in [
        ("sha224", "95e9a0db962095adaebe9b2d6f0dbce2d499f112f2d2b7273fa6870e"),
        ("sha256", "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54"),
        ("sha384", "4ece084485813e9088d2c63a041bc5b44f9ef1012a2b588f3cd11f05033ac4c60c2ef6ab4030fe8296248df163f44952"),
        ("sha512", "80b24263c7c1a3ebb71493c1dd7be8b49b46d1f41b4aeec1121b013783f8f3526b56d037e05f2598bd0fd2215d6a1e5295e64f73f63f0aec8b915a985d786598"),
    ] {
        assert_eq!(hex(&hmac_digest(name, &[0xaa; 131], data).unwrap()), expected, "{name}");
    }
}
