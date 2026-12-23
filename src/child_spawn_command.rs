//! Children by std's `Command`.
use serde_json::Value;
use std::process::{Command, Stdio};

#[cfg(unix)]
pub(crate) fn start(
    request: &Value,
    channel: Option<super::Channel>,
) -> std::io::Result<(super::Spawned, Vec<crate::child_stdio::Extra>)> {
    let mut command = command(request);
    if let (Some(channel), Some(place)) = (&channel, crate::child_stdio::channel(request)) {
        command.envs(channel.environment(place));
    }
    let end = channel.map(|channel| channel.end);
    let prepared = crate::child_stdio::prepare(&mut command, request, end)?;
    let child = command.spawn()?;
    drop(prepared.guards);
    Ok((child.into(), prepared.extras))
}

pub(crate) fn command(request: &Value) -> Command {
    let mut command = Command::new(request["file"].as_str().unwrap_or_default());
    #[cfg(unix)]
    if let Some(name) = request["argv0"].as_str() {
        std::os::unix::process::CommandExt::arg0(&mut command, name);
    }
    if let Some(arguments) = request["args"].as_array() {
        command.args(arguments.iter().map(|arg| arg.as_str().unwrap_or_default()));
    }
    if let Some(cwd) = request["cwd"].as_str() {
        command.current_dir(cwd);
    }
    configure_environment(&mut command, &request["env"]);
    command
        .stdin(stdio(request, 0))
        .stdout(stdio(request, 1))
        .stderr(stdio(request, 2));
    configure_process_group(&mut command, request["detached"].as_bool().unwrap_or(false));
    command
}

/// A mode that is a number is a descriptor of this process.
#[cfg(unix)]
fn given(request: &Value, fd: usize) -> Option<Stdio> {
    request["stdio"][fd]
        .as_i64()
        .and_then(crate::child_stdio::standard)
}
#[cfg(not(unix))]
fn given(_request: &Value, _fd: usize) -> Option<Stdio> {
    None
}

fn stdio(request: &Value, fd: usize) -> Stdio {
    given(request, fd).unwrap_or_else(|| standard_stdio(request, fd))
}

fn standard_stdio(request: &Value, fd: usize) -> Stdio {
    match crate::process_compat::stdio_mode(request, fd) {
        "ignore" => Stdio::null(),
        "inherit" => Stdio::inherit(),
        _ => Stdio::piped(),
    }
}

fn configure_environment(command: &mut Command, environment: &Value) {
    if let Some(environment) = environment.as_object() {
        command.env_clear();
        for (key, value) in environment {
            command.env(key, value.as_str().unwrap_or_default());
        }
    }
}

#[cfg(unix)]
fn configure_process_group(command: &mut Command, detached: bool) {
    use std::os::unix::process::CommandExt;
    if detached {
        // setsid creates a fresh session + process group AND detaches from the
        // controlling terminal, matching Node's { detached: true } semantics
        // (see child_process.spawn / fork). The parent can exit and the child
        // keeps running — Drop skips cleanup when the handle was also unref'd.
        unsafe {
            command.pre_exec(|| {
                if libc::setsid() < 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
    } else {
        command.process_group(0);
    }
}
#[cfg(not(unix))]
fn configure_process_group(_command: &mut Command, _detached: bool) {}
