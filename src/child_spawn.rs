//! Starts the child processes of a test file.
#[cfg(not(target_os = "linux"))]
#[path = "child_spawn_command.rs"]
mod platform;
#[cfg(target_os = "linux")]
#[path = "child_spawn_linux.rs"]
mod platform;

#[cfg(not(unix))]
pub(crate) use platform::command;
#[cfg(unix)]
pub(crate) use platform::start;
#[cfg(unix)]
pub(crate) use unix::{Channel, Spawned};

#[cfg(unix)]
mod unix {
    use std::os::fd::OwnedFd;
    use std::os::unix::process::ExitStatusExt;
    use std::process::{ChildStderr, ChildStdin, ChildStdout, ExitStatus};

    /// The child's end of its IPC channel, and how the messages are written.
    pub(crate) struct Channel {
        pub end: OwnedFd,
        pub mode: &'static str,
    }
    impl Channel {
        /// What tells the child of the channel, which has the number `place` there.
        pub fn environment(&self, place: usize) -> [(&'static str, String); 2] {
            [
                ("NODE_CHANNEL_FD", place.to_string()),
                ("NODE_CHANNEL_SERIALIZATION_MODE", self.mode.to_string()),
            ]
        }
    }

    /// A child, as std's `Child`, which only std's `Command` can make.
    #[derive(Default)]
    pub(crate) struct Spawned {
        pub(super) pid: u32,
        status: Option<ExitStatus>,
        pub stdin: Option<ChildStdin>,
        pub stdout: Option<ChildStdout>,
        pub stderr: Option<ChildStderr>,
    }
    impl Spawned {
        pub fn id(&self) -> u32 {
            self.pid
        }
        /// The end of the child, once it has come.
        pub fn try_wait(&mut self) -> std::io::Result<Option<ExitStatus>> {
            self.reap(libc::WNOHANG)
        }
        /// Closes the child's input, so that a child that reads it to its end does end.
        pub fn wait(&mut self) -> std::io::Result<ExitStatus> {
            drop(self.stdin.take());
            loop {
                match self.reap(0) {
                    Ok(Some(status)) => return Ok(status),
                    Err(error) if error.kind() != std::io::ErrorKind::Interrupted => {
                        return Err(error)
                    }
                    _ => {}
                }
            }
        }
        fn reap(&mut self, options: i32) -> std::io::Result<Option<ExitStatus>> {
            if self.status.is_some() {
                return Ok(self.status);
            }
            let mut status = 0;
            // SAFETY: the status is written to a live integer.
            match unsafe { libc::waitpid(self.pid as i32, &mut status, options) } {
                0 => Ok(None),
                -1 => Err(std::io::Error::last_os_error()),
                _ => {
                    self.status = Some(ExitStatus::from_raw(status));
                    Ok(self.status)
                }
            }
        }
    }
    #[cfg(not(target_os = "linux"))]
    impl From<std::process::Child> for Spawned {
        fn from(child: std::process::Child) -> Self {
            Self {
                pid: child.id(),
                status: None,
                stdin: child.stdin,
                stdout: child.stdout,
                stderr: child.stderr,
            }
        }
    }
}

#[cfg(all(test, target_os = "linux"))]
#[path = "child_spawn_tests.rs"]
mod tests;
