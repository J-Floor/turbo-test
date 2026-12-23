//! Node's errors for a specifier that a package, or the `node:` scheme, refuses.

use oxc_resolver::ResolveError;
use std::path::Path;

/// The message and the code.
pub type Refusal = (String, &'static str);

pub fn unknown_builtin(spec: &str) -> Option<Refusal> {
    spec.starts_with("node:").then(|| {
        let text = format!("No such built-in module: {spec}");
        (text, "ERR_UNKNOWN_BUILTIN_MODULE")
    })
}

/// `importer` is the module an `import` is in; Node does not name that of a `require()`.
pub fn refused(error: &ResolveError, importer: Option<&str>) -> Option<Refusal> {
    let from = importer.map_or_else(String::new, |name| format!(" imported from {name}"));
    match error {
        ResolveError::PackagePathNotExported {
            subpath,
            package_json_path,
            ..
        } => Some(not_exported(subpath, package_json_path, &from)),
        ResolveError::InvalidPackageTarget(target, key, package) => {
            Some(invalid_target(target, key, package, &from))
        }
        _ => None,
    }
}

fn not_exported(subpath: &str, package: &Path, from: &str) -> Refusal {
    let package = package.display();
    let text = match subpath {
        "." => format!("No \"exports\" main defined in {package}{from}"),
        _ => {
            format!("Package subpath '{subpath}' is not defined by \"exports\" in {package}{from}")
        }
    };
    (text, "ERR_PACKAGE_PATH_NOT_EXPORTED")
}

fn invalid_target(target: &str, key: &str, package: &Path, from: &str) -> Refusal {
    let what = match key {
        "." => format!("main target \"{target}\" defined"),
        _ => format!("target \"{target}\" defined for '{key}'"),
    };
    let hint = match target.starts_with("./") {
        true => "",
        false => "; targets must start with \"./\"",
    };
    let package = package.display();
    let text = format!("Invalid \"exports\" {what} in the package config {package}{from}{hint}");
    (text, "ERR_INVALID_PACKAGE_TARGET")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_target_is_named_with_its_subpath() {
        let error = |target: &str, key: &str| {
            let package = "/p/package.json".into();
            let error = ResolveError::InvalidPackageTarget(target.into(), key.into(), package);
            refused(&error, Some("/a.js")).unwrap().0
        };
        assert_eq!(
            error("x.js", "."),
            "Invalid \"exports\" main target \"x.js\" defined in the package config /p/package.json imported from /a.js; targets must start with \"./\""
        );
        assert_eq!(
            error("./../x.js", "./y"),
            "Invalid \"exports\" target \"./../x.js\" defined for './y' in the package config /p/package.json imported from /a.js"
        );
    }

    #[test]
    fn other_errors_are_not_refusals() {
        assert!(refused(&ResolveError::NotFound("x".into()), None).is_none());
        assert!(unknown_builtin("nope").is_none());
    }
}
