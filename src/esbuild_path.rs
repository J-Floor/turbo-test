//! The platform-specific npm esbuild entry point, shared by discovery and execution.
use std::path::{Path, PathBuf};

#[cfg(windows)]
const NAMES: &[&str] = &["esbuild.cmd", "esbuild.exe", "esbuild"];
#[cfg(not(windows))]
const NAMES: &[&str] = &["esbuild"];

pub fn local(root: &Path) -> Option<PathBuf> {
    in_folder(&root.join("node_modules/.bin"))
}

/// The esbuild that another package of the project brought: pnpm links it in a folder of its own.
fn of_a_dependency(from: &Path) -> Option<PathBuf> {
    from.ancestors()
        .find_map(|root| in_folder(&root.join("node_modules/.pnpm/node_modules/.bin")))
}

/// A run of the binary without its npm launcher, which names an esbuild, uses the project's.
pub fn choose_for(cwd: &Path) {
    // (empty is unset, as for the launcher)
    if std::env::var_os("TURBO_ESBUILD").is_some_and(|path| path.is_empty()) {
        std::env::remove_var("TURBO_ESBUILD");
    }
    if std::env::var_os("TURBO_ESBUILD").is_none() {
        if let Some(path) = of_a_dependency(cwd) {
            std::env::set_var("TURBO_ESBUILD", path);
        }
    }
}

fn in_folder(bin: &Path) -> Option<PathBuf> {
    NAMES
        .iter()
        .map(|name| bin.join(name))
        .find(|path| path.exists())
}

#[cfg(test)]
#[path = "esbuild_path_tests.rs"]
mod tests;
