use super::*;

#[test]
fn rsa_key_material_exports_imports_derives_and_signs_real_bytes() {
    let mut rng = ChaCha20Rng::from_seed([7; 32]);
    let key = RsaPrivateKey::new(&mut rng, 1024).unwrap();
    let private = private_der(&key).unwrap();
    let public = public_der(&RsaPublicKey::from(&key)).unwrap();
    assert!(
        matches!(key_operation("private", &private), Ok(Output::Bytes(bytes)) if bytes == private)
    );
    assert!(
        matches!(key_operation("public", &public), Ok(Output::Bytes(bytes)) if bytes == public)
    );
    assert!(
        matches!(key_operation("derive", &private), Ok(Output::Bytes(bytes)) if bytes == public)
    );
    assert!(
        matches!(key_operation("details-private", &private), Ok(Output::Details(1024, exponent)) if exponent == "65537")
    );
    assert!(
        matches!(key_operation("details-public", &public), Ok(Output::Details(1024, exponent)) if exponent == "65537")
    );
    let Output::Bytes(signature) = sign("sha256", b"message", &private).unwrap() else {
        panic!("RSA sign must produce bytes");
    };
    assert!(matches!(
        verify("sha256", b"message", &public, &signature),
        Ok(Output::Verified(true))
    ));
    assert!(matches!(
        verify("sha256", b"changed", &public, &signature),
        Ok(Output::Verified(false))
    ));
    assert!(matches!(
        verify("sha256", b"message", &public, &[1, 2, 3]),
        Ok(Output::Verified(false))
    ));
}

#[test]
fn rsa_malformed_keys_invalid_parameters_and_unknown_operations_are_errors() {
    assert!(key_operation("private", &[1, 2, 3]).is_err());
    assert!(key_operation("public", &[1, 2, 3]).is_err());
    assert!(key_operation("derive", &[1, 2, 3]).is_err());
    assert!(key_operation("details-private", &[1, 2, 3]).is_err());
    assert!(key_operation("details-public", &[1, 2, 3]).is_err());
    assert!(key_operation("unknown", &[]).is_err());
    assert!(generate(256, 65537).is_err());
    assert!(generate(2048, 2).is_err());
    assert!(operation("unknown", &[vec![], vec![], vec![]], 2048, 65537).is_err());
}

#[test]
fn rsa_csprng_entropy_errors_are_propagated_instead_of_manufacturing_keys() {
    let error = rng_with_entropy(|_| Err("controlled OS entropy failure".into()));
    assert!(matches!(error, Err(message) if message == "controlled OS entropy failure"));
}

#[test]
fn rsa_jwks_round_trip_and_sha2_signatures_verify() {
    let mut rng = ChaCha20Rng::from_seed([9; 32]);
    let key = RsaPrivateKey::new(&mut rng, 1024).unwrap();
    let private = private_der(&key).unwrap();
    let public = public_der(&RsaPublicKey::from(&key)).unwrap();
    for (half, der) in [("private", &private), ("public", &public)] {
        let Ok(Output::Bytes(jwk)) = operation(
            &format!("export-jwk-{half}"),
            &[der.clone(), vec![], vec![]],
            0,
            0,
        ) else {
            panic!("JWK export must produce bytes");
        };
        let imported = operation(&format!("import-jwk-{half}"), &[jwk, vec![], vec![]], 0, 0);
        assert!(matches!(imported, Ok(Output::Bytes(bytes)) if &bytes == der));
    }
    for hash in ["sha1", "sha224", "sha384", "sha512"] {
        let inputs = [b"message".to_vec(), private.clone(), vec![]];
        let Ok(Output::Bytes(signature)) = operation(&format!("{hash}:sign"), &inputs, 0, 0) else {
            panic!("RSA sign must produce bytes");
        };
        let inputs = [b"message".to_vec(), public.clone(), signature];
        for (name, valid) in [(hash, true), ("sha256", false)] {
            let verified = operation(&format!("{name}:verify"), &inputs, 0, 0);
            assert!(matches!(verified, Ok(Output::Verified(value)) if value == valid));
        }
    }
    assert!(sign("md5", b"message", &private).is_err());
    assert!(import_jwk_public(b"not json").is_err());
    assert!(import_jwk_private(b"{}").is_err());
    assert!(import_jwk_public(br#"{"n":"!","e":"AQAB"}"#).is_err());
}

#[test]
fn keys_over_the_limit_are_refused_by_size() {
    let file = include_str!("../tests/data/crypto-ecdsa-rsa/rsa-4104.json");
    let key: serde_json::Value = serde_json::from_str(file).unwrap();
    let der = |field: &str| {
        use base64::engine::general_purpose::STANDARD;
        STANDARD.decode(key[field].as_str().unwrap()).unwrap()
    };
    assert_eq!(public(&der("spki")).unwrap_err(), TOO_LARGE);
    let jwk = key["jwk"].to_string().into_bytes();
    assert!(matches!(import_jwk_public(&jwk), Err(message) if message == TOO_LARGE));
    // a leading zero, which some JWK writers keep, does not count
    let zero_led = |zeros: usize, bytes: usize| {
        let n = [vec![0; zeros], vec![0xff; bytes]].concat();
        let jwk = serde_json::json!({ "n": URL_SAFE_NO_PAD.encode(n), "e": "AQAB" });
        import_jwk_public(jwk.to_string().as_bytes())
    };
    assert!(zero_led(1, 512).is_ok());
    assert!(matches!(zero_led(0, 513), Err(message) if message == TOO_LARGE));
    assert_ne!(public(&[1, 2, 3]).unwrap_err(), TOO_LARGE);
}
