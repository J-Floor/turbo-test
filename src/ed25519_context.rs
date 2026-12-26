//! Ed25519ctx (RFC 8032, section 5.1): Ed25519 over a message and a context of 1 to 255 bytes.
//! ring, which does plain Ed25519, does not offer it. A signature needs only a multiplication of the
//! base point, in constant time.
use curve25519_dalek::edwards::{CompressedEdwardsY, EdwardsPoint};
use curve25519_dalek::scalar::{clamp_integer, Scalar};
use ring::digest::{Context, SHA512};
use zeroize::Zeroizing;

const DOMAIN: &[u8] = b"SigEd25519 no Ed25519 collisions\0";

/// A context and the message after it.
pub(crate) struct Input<'a> {
    length: [u8; 1],
    context: &'a [u8],
    message: &'a [u8],
}

impl<'a> Input<'a> {
    /// Reads `bytes`: the length of the context in one byte, the context and the message.
    pub(crate) fn read(bytes: &'a [u8]) -> Result<Self, String> {
        let (length, rest) = bytes.split_first().ok_or("Missing Ed25519 context")?;
        let (context, message) = rest
            .split_at_checked(usize::from(*length))
            .ok_or("Invalid Ed25519 context")?;
        Ok(Self {
            length: [*length],
            context,
            message,
        })
    }

    fn scalar(&self, parts: &[&[u8]]) -> Scalar {
        let mut all = vec![DOMAIN, &self.length, self.context];
        all.extend_from_slice(parts);
        all.push(self.message);
        Scalar::from_bytes_mod_order_wide(&sha512(&all))
    }
}

fn sha512(parts: &[&[u8]]) -> Zeroizing<[u8; 64]> {
    let mut hash = Context::new(&SHA512);
    parts.iter().for_each(|part| hash.update(part));
    let mut out = Zeroizing::new([0; 64]);
    out.copy_from_slice(hash.finish().as_ref());
    out
}

fn array(bytes: &[u8]) -> Result<[u8; 32], String> {
    bytes
        .try_into()
        .map_err(|_| "Ed25519 values must be 32 bytes".to_string())
}

pub(crate) fn sign(input: &Input, seed: &[u8]) -> Result<Vec<u8>, String> {
    let expanded = sha512(&[seed]);
    let (scalar, prefix) = expanded.split_at(32);
    let clamped = Zeroizing::new(clamp_integer(array(scalar)?));
    let secret = Zeroizing::new(Scalar::from_bytes_mod_order(*clamped));
    let public = EdwardsPoint::mul_base(&secret).compress();
    let nonce = Zeroizing::new(input.scalar(&[prefix]));
    let point = EdwardsPoint::mul_base(&nonce).compress();
    let challenge = input.scalar(&[point.as_bytes(), public.as_bytes()]);
    let answer = challenge * *secret + *nonce;
    Ok([*point.as_bytes(), answer.to_bytes()].concat())
}

/// Whether `signature` is valid: the equation without the cofactor, as OpenSSL and ring check it.
pub(crate) fn verify(input: &Input, public: &[u8], signature: &[u8]) -> bool {
    recomputed(input, public, signature).is_some_and(|point| signature[..32] == point)
}

fn recomputed(input: &Input, public: &[u8], signature: &[u8]) -> Option<[u8; 32]> {
    let (point, answer) = signature.split_at_checked(32)?;
    let answer = Option::from(Scalar::from_canonical_bytes(array(answer).ok()?))?;
    let key = CompressedEdwardsY(array(public).ok()?).decompress()?;
    let challenge = input.scalar(&[point, public]);
    let point = EdwardsPoint::vartime_double_scalar_mul_basepoint(&challenge, &-key, &answer);
    Some(point.compress().to_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(text: &str) -> Vec<u8> {
        (0..text.len())
            .step_by(2)
            .map(|at| u8::from_str_radix(&text[at..at + 2], 16).unwrap())
            .collect()
    }

    fn packed(context: &[u8], message: &[u8]) -> Vec<u8> {
        [&[context.len() as u8], context, message].concat()
    }

    /// RFC 8032, section 7.2: the vectors "foo" and "bar".
    #[test]
    fn matches_the_vectors_of_the_rfc() {
        let seed = hex("0305334e381af78f141cb666f6199f57bc3495335a256a95bd2a55bf546663f6");
        let public = hex("dfc9425e4f968f7f0c29f0259cf5f9aed6851c2bb4ad8bfb860cfee0ab248292");
        let message = hex("f726936d19c800494e3fdaff20b276a8");
        for (context, wanted) in [
            ("foo", "55a4cc2f70a54e04288c5f4cd1e45a7bb520b36292911876cada7323198dd87a8b36950b95130022907a7fb7c4e9b2d5f6cca685a587b4b21f4b888e4e7edb0d"),
            ("bar", "fc60d5872fc46b3aa69f8b5b4351d5808f92bcc044606db097abab6dbcb1aee3216c48e8b3b66431b5b186d1d28f8ee15a5ca2df6668346291c2043d4eb3e90d"),
        ] {
            let bytes = packed(context.as_bytes(), &message);
            let input = Input::read(&bytes).unwrap();
            let signature = sign(&input, &seed).unwrap();
            assert_eq!(signature, hex(wanted), "{context}");
            assert!(verify(&input, &public, &signature));
            let other = packed(b"baz", &message);
            assert!(!verify(&Input::read(&other).unwrap(), &public, &signature));
        }
    }

    #[test]
    fn refuses_what_is_not_a_signature() {
        let bytes = packed(b"c", b"m");
        let input = Input::read(&bytes).unwrap();
        let public = [1; 32];
        assert!(!verify(&input, &public, &[]));
        assert!(!verify(&input, &public, &[0; 63]));
        assert!(!verify(&input, &public, &[0xff; 64]));
        assert!(!verify(&input, &[2; 31], &[0; 64]));
        assert!(Input::read(&[]).is_err());
        assert!(Input::read(&[2, 0]).is_err());
        assert!(sign(&input, &[7; 32]).is_ok());
    }
}
