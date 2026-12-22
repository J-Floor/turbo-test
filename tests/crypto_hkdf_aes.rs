//! WebCrypto HKDF, and AES-CBC, AES-CTR and AES-ECB in node:crypto and WebCrypto.
#![cfg(unix)]
mod common;
mod modes;

#[test]
fn hkdf_derives_what_node_derives() {
    let source = include_str!("data/crypto-hkdf-aes/hkdf.test.cjs");
    modes::matches_node("crypto-hkdf", &[("hkdf.test.cjs", source)], 6);
}

#[test]
fn aes_block_modes_match_node() {
    let source = include_str!("data/crypto-hkdf-aes/aes.test.cjs");
    modes::matches_node("crypto-aes", &[("aes.test.cjs", source)], 6);
}
