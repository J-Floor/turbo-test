//! `import('data:text/javascript,...')`: a module whose source is its URL. The registry keeps modules
//! by path, so each URL gets a name of its own that no file has.
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};

use base64::engine::general_purpose::{GeneralPurpose, GeneralPurposeConfig};
use base64::engine::DecodePaddingMode;
use base64::Engine;
use sha2::{Digest, Sha256};

const PREFIX: &str = "data:text/javascript;";

fn urls() -> &'static RwLock<HashMap<PathBuf, String>> {
    static URLS: OnceLock<RwLock<HashMap<PathBuf, String>>> = OnceLock::new();
    URLS.get_or_init(Default::default)
}

/// The name of the module that `spec` holds; `None` when it is no JavaScript in a data URL.
pub fn name(spec: &str) -> Option<PathBuf> {
    source_of(spec)?;
    let name = PathBuf::from(format!("{PREFIX}{:x}", Sha256::digest(spec)));
    let mut urls = urls().write().unwrap();
    urls.entry(name.clone()).or_insert_with(|| spec.to_string());
    Some(name)
}

/// The URL behind a [`name`].
pub fn url(name: &Path) -> Option<String> {
    name.to_str()?.starts_with(PREFIX).then_some(())?;
    urls().read().unwrap().get(name).cloned()
}

/// The source behind a [`name`].
pub fn source(name: &Path) -> Option<String> {
    source_of(&url(name)?)
}

fn source_of(spec: &str) -> Option<String> {
    let (head, rest) = spec.strip_prefix("data:")?.split_once(',')?;
    let mut head = head.split(';').map(|part| part.trim().to_ascii_lowercase());
    if !matches!(
        head.next()?.as_str(),
        "text/javascript" | "application/javascript"
    ) {
        return None;
    }
    // as in every URL: line breaks and tabs do not count, and a query or hash is not of the body
    let body = rest.split(['?', '#']).next()?;
    let body: String = body.chars().filter(|c| !"\t\r\n".contains(*c)).collect();
    let body = percent_encoding::percent_decode_str(&body);
    let bytes: Vec<u8> = match head.next_back().as_deref() {
        Some("base64") => decode_base64(&body.collect::<Vec<u8>>())?,
        _ => body.collect(),
    };
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn decode_base64(text: &[u8]) -> Option<Vec<u8>> {
    let any_padding =
        GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent);
    GeneralPurpose::new(&base64::alphabet::STANDARD, any_padding)
        .decode(text)
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn javascript_in_a_url_is_decoded_as_in_node() {
        let cases = [
            (
                "data:text/javascript,export%20default%207",
                "export default 7",
            ),
            ("data:text/javascript;charset=utf-8,a\nb", "ab"),
            ("data:text/javascript;base64,YT0x", "a=1"),
            ("data:text/javascript;base64,YT0", "a="),
            ("data:Application/JavaScript,x?y#z", "x"),
        ];
        for (url, source) in cases {
            assert_eq!(source_of(url).as_deref(), Some(source), "{url}");
        }
        for other in ["data:text/css,a", "data:,a", "./data:text/javascript,a"] {
            assert_eq!(source_of(other), None, "{other}");
        }
    }

    #[test]
    fn each_url_is_a_module_of_its_own() {
        let one = name("data:text/javascript,1//?a").unwrap();
        assert_ne!(one, name("data:text/javascript,1/?a").unwrap());
        assert_eq!(source(&one).as_deref(), Some("1//"));
        assert_eq!(url(Path::new("/a/b.js")), None);
    }
}
