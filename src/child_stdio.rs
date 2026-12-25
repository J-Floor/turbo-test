//! The descriptors of a child process beyond stdin, stdout and stderr, and the ones that are a
//! descriptor of the parent (Node's `stdio` option, on Unix).
use serde_json::Value;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::net::UnixStream;
#[cfg(not(target_os = "linux"))]
use std::os::unix::process::CommandExt;
#[cfg(not(target_os = "linux"))]
use std::process::{Command, Stdio};

/// A `'pipe'` beyond stderr: a socket pair, as libuv makes one, so it carries bytes both ways.
pub(crate) struct Extra {
    pub fd: i32,
    pub pipe: UnixStream,
}
/// The descriptors from 3 on: where each of the child's comes from, and what the parent keeps.
#[derive(Default)]
pub(crate) struct Beyond {
    pub moves: Vec<(i32, OwnedFd)>,
    pub extras: Vec<Extra>,
}
/// What the parent keeps. The guards must live until the child is spawned.
#[cfg(not(target_os = "linux"))]
#[derive(Default)]
pub(crate) struct Prepared {
    pub extras: Vec<Extra>,
    pub guards: Vec<OwnedFd>,
}

fn owned(fd: i32) -> std::io::Result<OwnedFd> {
    if fd < 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
}
/// The number of a socket or pipe of the parent that a child gets as one of its own. As in libuv, one
/// that becomes stdin, stdout or stderr blocks from now on, because programs expect that.
pub(crate) fn lend(from: &impl AsRawFd, blocking: bool) -> std::io::Result<Value> {
    let fd = from.as_raw_fd();
    if blocking {
        // SAFETY: the descriptor is open; the calls take and give numbers only.
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
        if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags & !libc::O_NONBLOCK) } < 0 {
            return Err(std::io::Error::last_os_error());
        }
    }
    Ok(fd.into())
}
/// A copy of `fd` with a number of at least `above`, closed when the child runs its program.
pub(crate) fn reserve(fd: i32, above: i32) -> std::io::Result<OwnedFd> {
    owned(unsafe { libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, above) })
}
/// The number of descriptors `stdio` names: at least the three standard ones.
pub(crate) fn count(request: &Value) -> i32 {
    let modes = request["stdio"].as_array().map_or(0, Vec::len);
    i32::try_from(modes).unwrap_or(i32::MAX).max(3)
}
/// The number of the IPC channel in the child: its place in `stdio`.
pub(crate) fn channel(request: &Value) -> Option<usize> {
    let modes = request["stdio"].as_array()?;
    modes.iter().position(|mode| mode == "ipc")
}
/// The parent's descriptor as a standard stream of the child.
#[cfg(not(target_os = "linux"))]
pub(crate) fn standard(fd: i64) -> Option<Stdio> {
    let fd = i32::try_from(fd).ok()?;
    reserve(fd, 3).ok().map(Stdio::from)
}
/// `channel` is the child's end of the IPC channel.
pub(crate) fn beyond_stderr(
    request: &Value,
    mut channel: Option<OwnedFd>,
) -> std::io::Result<Beyond> {
    let count = count(request);
    let mut beyond = Beyond::default();
    let modes = request["stdio"].as_array().into_iter().flatten();
    for (fd, mode) in (0..).zip(modes).skip(3) {
        let from = match mode.as_str() {
            Some("ipc") => channel.take(),
            _ => source(fd, mode, count, &mut beyond.extras)?,
        };
        beyond.moves.extend(from.map(|from| (fd, from)));
    }
    Ok(beyond)
}
/// Set the descriptors from 3 on. Command's own error pipe must not get one of their numbers,
/// where the child would overwrite it: guards take the free ones.
#[cfg(not(target_os = "linux"))]
pub(crate) fn prepare(
    command: &mut Command,
    request: &Value,
    channel: Option<OwnedFd>,
) -> std::io::Result<Prepared> {
    let count = count(request);
    if count == 3 {
        return Ok(Prepared::default());
    }
    let Beyond { moves, extras } = beyond_stderr(request, channel)?;
    let guards = guards(count)?;
    unsafe {
        command.pre_exec(move || moves.iter().try_for_each(|(fd, from)| place(from, *fd)));
    }
    Ok(Prepared { extras, guards })
}
/// The descriptor that becomes `fd` in the child; none for one that stays closed.
fn source(
    fd: i32,
    mode: &Value,
    above: i32,
    extras: &mut Vec<Extra>,
) -> std::io::Result<Option<OwnedFd>> {
    if let Some(from) = mode.as_i64() {
        return reserve(i32::try_from(from).unwrap_or(-1), above).map(Some);
    }
    match mode.as_str() {
        Some("inherit") => reserve(fd, above).map(Some),
        Some("pipe") => {
            let (parent, child) = UnixStream::pair()?;
            let pipe = UnixStream::from(reserve(parent.as_raw_fd(), above)?);
            pipe.set_nonblocking(true)?;
            extras.push(Extra { fd, pipe });
            reserve(child.as_raw_fd(), above).map(Some)
        }
        _ => Ok(None),
    }
}
#[cfg(not(target_os = "linux"))]
fn place(from: &OwnedFd, fd: i32) -> std::io::Result<()> {
    if unsafe { libc::dup2(from.as_raw_fd(), fd) } < 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}
/// Fill every free descriptor number below `count`.
#[cfg(not(target_os = "linux"))]
fn guards(count: i32) -> std::io::Result<Vec<OwnedFd>> {
    let mut guards = Vec::new();
    loop {
        let flags = libc::O_RDONLY | libc::O_CLOEXEC;
        let guard = owned(unsafe { libc::open(c"/dev/null".as_ptr(), flags) })?;
        if guard.as_raw_fd() >= count {
            return Ok(guards);
        }
        guards.push(guard);
    }
}
