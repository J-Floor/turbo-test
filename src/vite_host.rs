//! Run the project's own Vite/Vitest host once to resolve its executable configuration
//! (`scripts/vite-config-host.mjs`), then hand the JSON to the runner through
//! `TURBO_RESOLVED_CONFIG`. The host is not cached: a config may read any project file (J-OS's
//! scans every test file for `vi.mock(`), so its complete input set is not knowable up front.
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::Mutex;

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

struct Service {
    _child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

static SERVICE: Mutex<Option<Service>> = Mutex::new(None);

/// Start the host as the run's transform service (`--serve`): it resolves the configuration
/// (its first stdout line, written under `out_dir`) and then answers module requests until the
/// process exits. Returns the resolved config's path.
pub fn serve(root: &Path, config: Option<&Path>, out_dir: &Path) -> Result<PathBuf, String> {
    std::fs::create_dir_all(out_dir)
        .map_err(|e| format!("cannot create {}: {e}", out_dir.display()))?;
    let script = out_dir.join("vite-config-host.mjs");
    std::fs::write(&script, HOST).map_err(|e| format!("cannot write {}: {e}", script.display()))?;
    let mut command = Command::new(node());
    command
        .arg(&script)
        .arg(root)
        .arg("--serve")
        .current_dir(root);
    if let Some(config) = config {
        command.arg("--config").arg(config);
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .map_err(|e| format!("cannot start the Vite host ({}): {e}", node()))?;
    let stdin = child.stdin.take().ok_or("no host stdin")?;
    let mut stdout = BufReader::new(child.stdout.take().ok_or("no host stdout")?);
    let first = read_protocol_line(&mut stdout)
        .map_err(|e| format!("the Vite host did not resolve the configuration: {e}"))?;
    crate::resolved_config::parse(&first)?;
    let resolved = out_dir.join("resolved-config.json");
    std::fs::write(&resolved, first.trim_end())
        .map_err(|e| format!("cannot write {}: {e}", resolved.display()))?;
    *SERVICE.lock().unwrap() = Some(Service {
        _child: child,
        stdin,
        stdout,
    });
    Ok(resolved)
}

/// One request line to the transform service and its reply line.
const PROTOCOL: &str = "\u{1}jos ";

/// The next protocol line from the host; other stdout lines go to stderr.
fn read_protocol_line(stdout: &mut BufReader<ChildStdout>) -> Result<String, String> {
    loop {
        let mut line = String::new();
        let read = stdout
            .read_line(&mut line)
            .map_err(|e| format!("read: {e}"))?;
        if read == 0 {
            return Err("the Vite host exited".into());
        }
        match line.strip_prefix(PROTOCOL) {
            Some(reply) => return Ok(reply.to_string()),
            None => eprint!("{line}"),
        }
    }
}

pub fn request(message: &str) -> Result<String, String> {
    let mut guard = SERVICE.lock().unwrap_or_else(|p| p.into_inner());
    let service = guard
        .as_mut()
        .ok_or("the Vite transform service is not running")?;
    service
        .stdin
        .write_all(message.as_bytes())
        .and_then(|()| service.stdin.write_all(b"\n"))
        .and_then(|()| service.stdin.flush())
        .map_err(|e| format!("write: {e}"))?;
    read_protocol_line(&mut service.stdout)
}

/// Close the transform service stdin and reap the child process cleanly.
pub fn shutdown() {
    let service = SERVICE.lock().unwrap_or_else(|p| p.into_inner()).take();
    if let Some(mut service) = service {
        drop(service.stdin);
        drop(service.stdout);
        let _ = service._child.kill();
        let _ = service._child.wait();
    }
}
