//! Real synchronous child processes with concurrent pipe draining and bounded cleanup.
use base64::Engine;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

type Reader = JoinHandle<std::io::Result<Vec<u8>>>;

fn error_code(error: &std::io::Error) -> &'static str {
    match error.kind() {
        std::io::ErrorKind::NotFound => "ENOENT",
        std::io::ErrorKind::PermissionDenied => "EACCES",
        std::io::ErrorKind::InvalidInput => "EINVAL",
        std::io::ErrorKind::BrokenPipe => "EPIPE",
        _ => "UNKNOWN",
    }
}

fn error_json(code: &str, message: &str, errno: Option<i32>) -> Value {
    json!({ "code": code, "message": message, "errno": errno })
}

fn spawn_error(error: &std::io::Error) -> Value {
    json!({ "pid": 0, "status": null, "signal": null, "stdout": null, "stderr": null,
        "error": error_json(error_code(error), &error.to_string(), error.raw_os_error().map(|n| -n)) })
}

/// The mode of one standard stream: `stdio` is a single mode or one mode per descriptor.
fn stdio_mode(request: &Value, fd: usize) -> &str {
    match &request["stdio"] {
        Value::String(mode) => mode,
        Value::Array(modes) => modes.get(fd).and_then(Value::as_str).unwrap_or("pipe"),
        _ => "pipe",
    }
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
    match stdio_mode(request, fd) {
        "ignore" => Stdio::null(),
        "inherit" => Stdio::inherit(),
        _ => Stdio::piped(),
    }
}

pub(crate) fn command(request: &Value) -> Command {
    let mut command = Command::new(request["file"].as_str().unwrap_or_default());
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
    restore_child_signals(&mut command);
    command
}

fn configure_environment(command: &mut Command, environment: &Value) {
    if let Some(environment) = environment.as_object() {
        command.env_clear();
        for (key, value) in environment {
            command.env(key, value.as_str().unwrap_or_default());
        }
    }
}

/// A file size limit is set (the soft limit is not RLIM_INFINITY): only then can SIGXFSZ be
/// raised in this process or a child that inherits the limit.
#[cfg(unix)]
fn is_limited(soft: libc::rlim_t) -> bool {
    soft != libc::RLIM_INFINITY
}

/// Whether this process runs under a file size limit. Read once: nothing in-process can lower it
/// (Node has no setrlimit), so the answer holds for the whole run.
#[cfg(unix)]
fn file_size_limited() -> bool {
    static LIMITED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *LIMITED.get_or_init(|| {
        let mut limit = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        // a failed read counts as limited: restoring the default is the safe side
        unsafe {
            libc::getrlimit(libc::RLIMIT_FSIZE, &mut limit) != 0 || is_limited(limit.rlim_cur)
        }
    })
}

/// libuv resets every signal to its default in a child, so a child gets the SIGXFSZ default (the
/// runner itself ignores it, as Node does) and dies from it past its file size limit. Under no
/// limit the spawn is left alone: a pre_exec hook would cost the posix_spawn fast path of every
/// spawn from a large multi-threaded runner. (A child that lowers its own limit under an unlimited
/// runner then sees EFBIG, not a kill.)
#[cfg(unix)]
fn restore_child_signals(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    if !file_size_limited() {
        return;
    }
    // SAFETY: the hook runs between fork and exec and only calls libc::signal, which is
    // async-signal-safe; it allocates nothing and takes no lock.
    unsafe {
        command.pre_exec(|| {
            libc::signal(libc::SIGXFSZ, libc::SIG_DFL);
            Ok(())
        });
    }
}
#[cfg(not(unix))]
fn restore_child_signals(_command: &mut Command) {}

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

#[cfg(unix)]
fn terminate(child: &mut Child, signal: i32) {
    // Each child owns a new process group; kill descendants too so inherited pipes close.
    unsafe {
        libc::kill(-(child.id() as i32), signal);
    }
}
#[cfg(not(unix))]
fn terminate(child: &mut Child, _signal: i32) {
    let _ = child.kill();
}

struct ChildGuard(Child);
impl Drop for ChildGuard {
    fn drop(&mut self) {
        if self.0.try_wait().ok().flatten().is_none() {
            terminate(&mut self.0, 9);
            let _ = self.0.wait();
        }
    }
}

fn read_pipe(
    mut pipe: impl Read + Send + 'static,
    maximum: usize,
    overflow: Arc<AtomicBool>,
    finished: Arc<AtomicUsize>,
) -> Reader {
    std::thread::spawn(move || {
        let result = drain_pipe(&mut pipe, maximum, &overflow);
        finished.fetch_add(1, Ordering::Release);
        result
    })
}

fn read_optional_pipe<T: Read + Send + 'static>(
    pipe: Option<T>,
    maximum: usize,
    overflow: Arc<AtomicBool>,
    finished: Arc<AtomicUsize>,
) -> Reader {
    match pipe {
        Some(pipe) => read_pipe(pipe, maximum, overflow, finished),
        None => read_pipe(std::io::empty(), maximum, overflow, finished),
    }
}

fn write_optional_input<T: Write + Send + 'static>(
    pipe: Option<T>,
    input: Vec<u8>,
    finished: Arc<AtomicUsize>,
) -> JoinHandle<std::io::Result<()>> {
    match pipe {
        Some(pipe) => write_input(pipe, input, finished),
        None => write_input(std::io::sink(), Vec::new(), finished),
    }
}

fn drain_pipe(
    pipe: &mut impl Read,
    maximum: usize,
    overflow: &AtomicBool,
) -> std::io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        let count = pipe.read(&mut chunk)?;
        if count == 0 {
            return Ok(bytes);
        }
        let available = maximum.saturating_sub(bytes.len());
        bytes.extend_from_slice(&chunk[..count.min(available)]);
        if count > available {
            overflow.store(true, Ordering::Relaxed);
        }
    }
}

fn write_input(
    mut pipe: impl Write + Send + 'static,
    input: Vec<u8>,
    finished: Arc<AtomicUsize>,
) -> JoinHandle<std::io::Result<()>> {
    std::thread::spawn(move || {
        let result = pipe.write_all(&input);
        finished.fetch_add(1, Ordering::Release);
        result
    })
}

fn abort_reason(start: Instant, timeout: u64, overflow: &AtomicBool) -> Option<&'static str> {
    if overflow.load(Ordering::Relaxed) {
        return Some("ENOBUFS");
    }
    if timeout > 0 && start.elapsed() >= Duration::from_millis(timeout) {
        return Some("ETIMEDOUT");
    }
    None
}

fn wait_child(
    child: &mut Child,
    timeout: u64,
    overflow: &AtomicBool,
    signal: i32,
    finished: &AtomicUsize,
    cancelled: &impl Fn() -> bool,
) -> std::io::Result<(ExitStatus, Option<&'static str>)> {
    let start = Instant::now();
    loop {
        if cancelled() {
            return abort_child(child, 9, "ECANCELED");
        }
        if let Some(reason) = abort_reason(start, timeout, overflow) {
            return abort_child(child, signal, reason);
        }
        if finished.load(Ordering::Acquire) == 3 {
            if let Some(status) = child.try_wait()? {
                return Ok((status, None));
            }
        }
        std::thread::sleep(Duration::from_millis(1));
    }
}

fn abort_child(
    child: &mut Child,
    signal: i32,
    reason: &'static str,
) -> std::io::Result<(ExitStatus, Option<&'static str>)> {
    terminate(child, signal);
    let deadline = Instant::now() + Duration::from_millis(100);
    while Instant::now() < deadline {
        if let Some(status) = child.try_wait()? {
            terminate(child, 9);
            return Ok((status, Some(reason)));
        }
        std::thread::sleep(Duration::from_millis(1));
    }
    terminate(child, 9);
    Ok((child.wait()?, Some(reason)))
}

fn join_reader(reader: Reader) -> std::io::Result<Vec<u8>> {
    reader
        .join()
        .map_err(|_| std::io::Error::other("child pipe reader panicked"))?
}

#[cfg(unix)]
pub(crate) fn signal_name(status: &ExitStatus) -> Option<String> {
    use std::os::unix::process::ExitStatusExt;
    status.signal().map(|signal| {
        crate::platform_constants::signal_name(signal).unwrap_or_else(|| format!("SIG{signal}"))
    })
}
#[cfg(not(unix))]
fn signal_name(_status: &ExitStatus) -> Option<String> {
    None
}

fn completed(
    pid: u32,
    status: ExitStatus,
    error: Option<Value>,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
) -> Value {
    let encoding = base64::engine::general_purpose::STANDARD;
    json!({ "pid": pid, "status": status.code(), "signal": signal_name(&status),
        "stdout": encoding.encode(stdout), "stderr": encoding.encode(stderr),
        "error": error })
}

pub fn spawn(request: &Value, input: Vec<u8>) -> std::io::Result<Value> {
    spawn_with_cancel(request, input, || false)
}

#[cfg(unix)]
fn spawn_command(request: &Value) -> std::io::Result<Child> {
    let mut command = command(request);
    let _prepared = crate::child_stdio::prepare(&mut command, request)?;
    command.spawn()
}
#[cfg(not(unix))]
fn spawn_command(request: &Value) -> std::io::Result<Child> {
    command(request).spawn()
}

fn spawn_with_cancel(
    request: &Value,
    input: Vec<u8>,
    cancelled: impl Fn() -> bool,
) -> std::io::Result<Value> {
    let child = match spawn_command(request) {
        Ok(child) => child,
        Err(error) => return Ok(spawn_error(&error)),
    };
    let mut child = ChildGuard(child);
    let maximum = request["maxBuffer"].as_u64().unwrap_or(1_048_576) as usize;
    let overflow = Arc::new(AtomicBool::new(false));
    let finished = Arc::new(AtomicUsize::new(0));
    let stdout = read_optional_pipe(
        child.0.stdout.take(),
        maximum,
        overflow.clone(),
        finished.clone(),
    );
    let stderr = read_optional_pipe(
        child.0.stderr.take(),
        maximum,
        overflow.clone(),
        finished.clone(),
    );
    let writer = write_optional_input(child.0.stdin.take(), input, finished.clone());
    let pid = child.0.id();
    let result = wait_child(
        &mut child.0,
        request["timeout"].as_u64().unwrap_or(0),
        &overflow,
        request["killSignal"].as_i64().unwrap_or(15) as i32,
        &finished,
        &cancelled,
    );
    let mut output = finish_child(child, pid, result, stdout, stderr, writer, overflow)?;
    for (fd, name) in [(1, "stdout"), (2, "stderr")] {
        if stdio_mode(request, fd) != "pipe" {
            output[name] = Value::Null;
        }
    }
    Ok(output)
}

fn finish_child(
    mut child: ChildGuard,
    pid: u32,
    result: std::io::Result<(ExitStatus, Option<&'static str>)>,
    stdout: Reader,
    stderr: Reader,
    writer: JoinHandle<std::io::Result<()>>,
    overflow: Arc<AtomicBool>,
) -> std::io::Result<Value> {
    if result.is_err() {
        terminate(&mut child.0, 9);
        let _ = child.0.wait();
    }
    let stdout = join_reader(stdout);
    let stderr = join_reader(stderr);
    let write_result = writer
        .join()
        .unwrap_or_else(|_| Err(std::io::Error::other("child input writer panicked")));
    let stdout = stdout?;
    let stderr = stderr?;
    let (status, mut reason) = result?;
    if overflow.load(Ordering::Relaxed) && reason.is_none() {
        reason = Some("ENOBUFS");
    }
    let error = reason
        .map(|code| error_json(code, &format!("spawnSync {code}"), None))
        .or_else(|| {
            write_result.err().map(|error| {
                error_json(
                    error_code(&error),
                    &error.to_string(),
                    error.raw_os_error().map(|n| -n),
                )
            })
        });
    Ok(completed(pid, status, error, stdout, stderr))
}

fn input_bytes(value: v8::Local<v8::Value>) -> Vec<u8> {
    let Ok(view) = v8::Local::<v8::ArrayBufferView>::try_from(value) else {
        return Vec::new();
    };
    let mut bytes = vec![0; view.byte_length()];
    view.copy_contents(&mut bytes);
    bytes
}

pub fn native_spawn_sync(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let Some(request) = args.get(0).to_string(scope) else {
        return;
    };
    let cancellation = crate::native_cancellation::for_isolate(scope);
    let isolate = scope.thread_safe_handle();
    let result = serde_json::from_str::<Value>(&request.to_rust_string_lossy(scope))
        .map_err(|error| error.to_string())
        .and_then(|request| {
            spawn_with_cancel(&request, input_bytes(args.get(1)), || {
                cancellation.cancelled() || isolate.is_execution_terminating()
            })
            .map_err(|error| error.to_string())
        });
    if cancellation.cancelled() || isolate.is_execution_terminating() {
        return;
    }
    match result {
        Ok(result) => {
            let text = v8::String::new(scope, &result.to_string()).unwrap();
            rv.set(text.into());
        }
        Err(error) => {
            let text = v8::String::new(scope, &error).unwrap();
            let error = v8::Exception::error(scope, text);
            scope.throw_exception(error);
        }
    }
}

/// The process identity that depends on the host, installed per run (not in the snapshot).
/// As in a Vitest worker, argv[0] and argv0 are Node's absolute path and argv[1] is the absolute
/// path of the program that runs the tests: this binary.
pub(crate) fn identity_js() -> String {
    let node = node_executable().unwrap_or_else(|| "node".into());
    let program = std::env::current_exe()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    format!(
        "{{ const p = globalThis.process; p.argv0 = {node}; p.argv.splice(0, p.argv.length, {node}, {program}); }}{version}",
        node = json!(node),
        program = json!(program),
        version = version_js(reported_node_version()),
    )
}

fn version_js(version: Option<&str>) -> String {
    version.map_or_else(String::new, |version| {
        format!(
            "globalThis.process.version = {tag}; globalThis.process.versions.node = {number};",
            tag = json!(format!("v{version}")),
            number = json!(version),
        )
    })
}

/// The version of `TURBO_NODE_EXECUTABLE`, asked once per run; None keeps the built-in one.
fn reported_node_version() -> Option<&'static str> {
    static VERSION: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    VERSION
        .get_or_init(|| {
            let features = std::env::var("TURBO_NODE_FEATURES").ok();
            node_version_of(
                std::env::var_os("TURBO_NODE_EXECUTABLE"),
                features.as_deref(),
            )
        })
        .as_deref()
}

/// A version is reported only for a major whose behaviour the run already claims: 24 (the
/// built-in version), or up to `--node-features`. A newer Node would make libraries take paths
/// for APIs this runtime does not have.
fn node_version_of(
    override_path: Option<std::ffi::OsString>,
    features: Option<&str>,
) -> Option<String> {
    let path = executable_path(std::path::PathBuf::from(override_path?))?;
    let version = node_version_flag(&path)?;
    claims_major(&version, features).then_some(version)
}

fn node_version_flag(path: &str) -> Option<String> {
    let output = Command::new(path).arg("--version").output().ok()?;
    let text = String::from_utf8(output.stdout).ok()?;
    Some(text.trim().strip_prefix('v')?.to_string())
}

fn claims_major(version: &str, features: Option<&str>) -> bool {
    let claimed = if features == Some("26") { 26 } else { 24 };
    let major = version
        .split('.')
        .next()
        .and_then(|major| major.parse().ok());
    major.is_some_and(|major: u32| (24..=claimed).contains(&major))
}

pub fn node_executable() -> Option<String> {
    node_executable_from(
        std::env::var_os("TURBO_NODE_EXECUTABLE"),
        std::env::var_os("PATH"),
    )
}
fn node_executable_from(
    override_path: Option<std::ffi::OsString>,
    search_path: Option<std::ffi::OsString>,
) -> Option<String> {
    if let Some(path) = override_path {
        if let Some(path) = executable_path(std::path::PathBuf::from(path)) {
            return Some(path);
        }
    }
    std::env::split_paths(&search_path?).find_map(|directory| {
        let name = if cfg!(windows) { "node.exe" } else { "node" };
        executable_path(directory.join(name))
    })
}

fn executable_path(path: std::path::PathBuf) -> Option<String> {
    if !is_executable(&path) {
        return None;
    }
    crate::canon::canonicalize(path)
        .ok()
        .map(|path| path.to_string_lossy().into_owned())
}

#[cfg(unix)]
fn is_executable(path: &std::path::Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    path.metadata()
        .is_ok_and(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
}
#[cfg(not(unix))]
fn is_executable(path: &std::path::Path) -> bool {
    path.is_file()
}

#[cfg(test)]
#[path = "process_compat_tests.rs"]
mod tests;
