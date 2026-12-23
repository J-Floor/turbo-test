//! The address of a DOM test file's page: the `url` option of its environment, chosen as Vitest
//! chooses it. The options in the file (`@vitest-environment-options {"url": …}`) replace the
//! config's `test.environmentOptions` as a whole, so a file that sets another option only gets
//! the default address.
use serde_json::Value;

/// Vitest's own default, for a run with a resolved config.
pub const VITEST_DEFAULT: &str = "http://localhost:3000/";
/// The default of a run without one.
pub const STATIC_DEFAULT: &str = "http://localhost/";

/// The key of `test.environmentOptions` that holds the options of `environment`.
pub fn options_key(environment: &str) -> &'static str {
    match environment {
        "happy-dom" => "happyDOM",
        _ => "jsdom",
    }
}

/// The address for a file with this `source`; `config` is the config's `url` for its environment.
pub fn choose(source: &str, config: Option<String>, default: &str) -> Result<String, String> {
    let option = match pragma_options(source)? {
        Some(options) => options["url"].as_str().map(String::from),
        None => config,
    };
    let text = option.unwrap_or_else(|| default.to_string());
    match url::Url::parse(&text) {
        Ok(url) if matches!(url.scheme(), "http" | "https") => Ok(url.into()),
        _ => Err(format!(
            "the environment option \"url\" must be an http or https URL, not {text:?}"
        )),
    }
}

/// The JSON after the first `@vitest-environment-options` (or jest-), to the end of its line.
fn pragma_options(source: &str) -> Result<Option<Value>, String> {
    let Some(text) = pragma_text(source) else {
        return Ok(None);
    };
    // a comment that ends on the same line is not part of the JSON
    let json = text.strip_suffix("*/").unwrap_or(text);
    match serde_json::from_str(json) {
        Ok(Value::Null) => Ok(None),
        Ok(options) => Ok(Some(options)),
        Err(e) => Err(format!("invalid JSON in the environment options: {e}")),
    }
}

fn pragma_text(source: &str) -> Option<&str> {
    const MARKER: &str = "-environment-options";
    source.match_indices(MARKER).find_map(|(at, _)| {
        let named = ["@vitest", "@jest"]
            .iter()
            .any(|name| source[..at].ends_with(name));
        let rest = &source[at + MARKER.len()..];
        let text = rest.trim_start();
        if !named || text.len() == rest.len() {
            return None;
        }
        text.lines().next()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chosen(source: &str, config: Option<&str>) -> Result<String, String> {
        choose(source, config.map(String::from), VITEST_DEFAULT)
    }

    #[test]
    fn the_file_wins_over_the_config_and_the_config_over_the_default() {
        let config = Some("https://config.example/a");
        assert_eq!(chosen("", None).unwrap(), VITEST_DEFAULT);
        assert_eq!(chosen("", config).unwrap(), "https://config.example/a");
        for source in [
            "// @vitest-environment-options {\"url\": \"https://file.example\"}\nit()",
            "/** @jest-environment-options {\"url\": \"https://file.example\"} */",
            "/**\r\n * @vitest-environment jsdom\r\n * @vitest-environment-options { \"url\": \"https://file.example/\" }\r\n */",
        ] {
            assert_eq!(chosen(source, config).unwrap(), "https://file.example/");
        }
    }

    #[test]
    fn options_in_the_file_replace_the_configs_as_a_whole() {
        let config = Some("https://config.example/");
        let other = "// @vitest-environment-options {\"pretendToBeVisual\": true}";
        assert_eq!(chosen(other, config).unwrap(), VITEST_DEFAULT);
        let null = "// @vitest-environment-options null";
        assert_eq!(chosen(null, config).unwrap(), "https://config.example/");
    }

    #[test]
    fn what_no_page_can_have_is_an_error() {
        for url in ["not a url", "about:blank", "file:///a.html"] {
            assert!(chosen("", Some(url)).unwrap_err().contains(url));
        }
        let broken = "// @vitest-environment-options {url: 1}";
        assert!(chosen(broken, None).unwrap_err().contains("invalid JSON"));
    }
}
