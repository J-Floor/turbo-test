//! Run the project's own Vite/Vitest host once to resolve its executable configuration
//! (`scripts/vite-config-host.mjs`), then hand the JSON to the runner through
//! `TURBO_RESOLVED_CONFIG`. The host is not cached: a config may read any project file (J-OS's
//! scans every test file for `vi.mock(`), so its complete input set is not knowable up front.
use std::path::{Path, PathBuf};
use std::process::Command;

const HOST: &str = include_str!("../scripts/vite-config-host.mjs");

fn node() -> String {
    std::env::var("TURBO_NODE").unwrap_or_else(|_| "node".into())
}

/// Resolve the config for `root` (and an explicit `--config`), write it under `out_dir` and
/// return its path. Any host failure is an error: there is no static fallback.
pub fn resolve(root: &Path, config: Option<&Path>, out_dir: &Path) -> Result<PathBuf, String> {
    std::fs::create_dir_all(out_dir)
        .map_err(|e| format!("cannot create {}: {e}", out_dir.display()))?;
    let script = out_dir.join("vite-config-host.mjs");
    std::fs::write(&script, HOST).map_err(|e| format!("cannot write {}: {e}", script.display()))?;
    let mut command = Command::new(node());
    command.arg(&script).arg(root).current_dir(root);
    if let Some(config) = config {
        command.arg("--config").arg(config);
    }
    let output = command
        .output()
        .map_err(|e| format!("cannot start the Vite config host ({}): {e}", node()))?;
    if !output.status.success() {
        return Err(format!(
            "the Vite config host failed ({}):\n{}",
            output.status,
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    let resolved = out_dir.join("resolved-config.json");
    crate::resolved_config::parse(&String::from_utf8_lossy(&output.stdout))?;
    std::fs::write(&resolved, &output.stdout)
        .map_err(|e| format!("cannot write {}: {e}", resolved.display()))?;
    Ok(resolved)
}

/// The `processEnv` changes the host recorded: `(name, Some(value))` set, `(name, None)` removed.
pub fn process_env(resolved: &Path) -> Option<Vec<(String, Option<String>)>> {
    let text = std::fs::read_to_string(resolved).ok()?;
    let json: serde_json::Value = serde_json::from_str(&text).ok()?;
    Some(
        json.get("processEnv")?
            .as_object()?
            .iter()
            .map(|(k, v)| (k.clone(), v.as_str().map(String::from)))
            .collect(),
    )
}
