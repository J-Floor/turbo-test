use super::*;

fn input(decrypt: bool, data: Vec<u8>, aad: Vec<u8>) -> Request {
    Request {
        decrypt,
        key: Zeroizing::new(vec![0; 32]),
        iv: vec![0; 12],
        data,
        aad,
    }
}

#[test]
fn aes_known_answer_and_authentication_failures() {
    let encrypted = operation(&input(false, vec![0; 16], vec![]), 16).unwrap();
    assert_eq!(
        &encrypted[..16],
        &[
            0xce, 0xa7, 0x40, 0x3d, 0x4d, 0x60, 0x6b, 0x6e, 0x07, 0x4e, 0xc5, 0xd3, 0xba, 0xf3,
            0x9d, 0x18
        ]
    );
    assert_eq!(
        operation(&input(true, encrypted.clone(), vec![]), 16).unwrap(),
        vec![0; 16]
    );
    for index in [0, 16, 31] {
        let mut changed = encrypted.clone();
        changed[index] ^= 1;
        assert!(operation(&input(true, changed, vec![]), 16).is_err());
    }
    assert!(operation(&input(true, encrypted, vec![1]), 16).is_err());
}

#[test]
fn configured_tags_and_empty_payloads_round_trip() {
    for length in 12..=16 {
        let encrypted = operation(&input(false, vec![], vec![1, 2]), length).unwrap();
        assert_eq!(encrypted.len(), length as usize);
        assert_eq!(
            operation(&input(true, encrypted, vec![1, 2]), length).unwrap(),
            Vec::<u8>::new()
        );
    }
    assert!(operation(&input(false, vec![], vec![]), 11).is_err());
}

#[test]
fn entropy_errors_return_no_random_output() {
    assert_eq!(
        random_with(3, |bytes| {
            bytes.copy_from_slice(&[1, 2, 3]);
            Ok(())
        })
        .unwrap(),
        [1, 2, 3]
    );
    assert_eq!(
        random_with(3, |_| Err("entropy unavailable".into())).unwrap_err(),
        "entropy unavailable"
    );
}

/// NIST SP 800-38A's first two blocks of F.1.1, F.2.1 and F.5.1.
#[test]
fn block_modes_follow_the_published_vectors() {
    let hex = |text: &str| -> Vec<u8> {
        (0..text.len() / 2)
            .map(|i| u8::from_str_radix(&text[2 * i..2 * i + 2], 16).unwrap())
            .collect()
    };
    let key = hex("2b7e151628aed2a6abf7158809cf4f3c");
    let plain = hex("6bc1bee22e409f96e93d7e117393172aae2d8a571e03ac9c9eb76fac45af8e51");
    let iv = hex("000102030405060708090a0b0c0d0e0f");
    let counter = hex("f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff");
    for (encrypt, decrypt, iv, expected) in [
        (
            "ecb-encrypt",
            "ecb-decrypt",
            &iv,
            "3ad77bb40d7a3660a89ecaf32466ef97f5d3d58503b9699de785895a96fdbaaf",
        ),
        (
            "cbc-encrypt",
            "cbc-decrypt",
            &iv,
            "7649abac8119b246cee98e9b12e9197d5086cb9b507219ee95db113a917678b2",
        ),
        (
            "ctr",
            "ctr",
            &counter,
            "874d6191b620e3261bef6864990db6ce9806f66b7970fdff8617187bb9fffdff",
        ),
    ] {
        let encrypted = blocks(encrypt, &key, iv, plain.clone()).unwrap();
        assert_eq!(encrypted, hex(expected), "{encrypt}");
        assert_eq!(blocks(decrypt, &key, iv, encrypted).unwrap(), plain);
    }
    assert!(blocks("cbc-encrypt", &key, &iv, vec![0; 15]).is_err());
    assert!(blocks("cbc-encrypt", &key, &iv[..12], plain.clone()).is_err());
    assert!(blocks("cbc-encrypt", &key[..15], &iv, plain.clone()).is_err());
    assert!(blocks("ofb", &key, &iv, plain).is_err());
}
