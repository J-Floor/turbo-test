//! The numbers of `fs.constants` and `os.constants.signals` that differ between platforms.
use serde_json::{json, Value};

#[cfg(unix)]
macro_rules! named {
    ($($name:ident),* $(,)?) => {
        [$((stringify!($name), libc::$name)),*]
            .into_iter()
            .map(|(name, number)| (name.to_owned(), json!(number)))
            .collect::<Value>()
    };
}

pub(crate) fn json() -> Value {
    json!({ "fs": open_flags(), "signals": signals() })
}
/// Node's name of a signal: SIGABRT and SIGIO, not their aliases SIGIOT and SIGPOLL.
#[cfg(unix)]
pub(crate) fn signal_name(number: i32) -> Option<String> {
    let table = signals();
    let mut names = table
        .as_object()?
        .iter()
        .filter(|(_, value)| value.as_i64() == Some(i64::from(number)))
        .map(|(name, _)| name.clone());
    names.find(|name| !matches!(name.as_str(), "SIGIOT" | "SIGPOLL"))
}
#[cfg(unix)]
fn open_flags() -> Value {
    let mut flags = named!(
        O_CREAT,
        O_EXCL,
        O_NOCTTY,
        O_TRUNC,
        O_APPEND,
        O_DIRECTORY,
        O_NOFOLLOW,
        O_SYNC,
        O_DSYNC,
        O_NONBLOCK,
    );
    #[cfg(target_os = "linux")]
    {
        flags["O_NOATIME"] = json!(libc::O_NOATIME);
        flags["O_DIRECT"] = json!(libc::O_DIRECT);
    }
    #[cfg(target_os = "macos")]
    {
        flags["O_SYMLINK"] = json!(libc::O_SYMLINK);
    }
    flags
}
#[cfg(unix)]
fn signals() -> Value {
    let mut signals = named!(
        SIGHUP, SIGINT, SIGQUIT, SIGILL, SIGTRAP, SIGABRT, SIGIOT, SIGBUS, SIGFPE, SIGKILL,
        SIGUSR1, SIGSEGV, SIGUSR2, SIGPIPE, SIGALRM, SIGTERM, SIGCHLD, SIGCONT, SIGSTOP, SIGTSTP,
        SIGTTIN, SIGTTOU, SIGURG, SIGXCPU, SIGXFSZ, SIGVTALRM, SIGPROF, SIGWINCH, SIGIO, SIGSYS,
    );
    #[cfg(target_os = "linux")]
    {
        signals["SIGSTKFLT"] = json!(libc::SIGSTKFLT);
        signals["SIGPOLL"] = json!(libc::SIGPOLL);
        signals["SIGPWR"] = json!(libc::SIGPWR);
    }
    #[cfg(target_os = "macos")]
    {
        signals["SIGINFO"] = json!(libc::SIGINFO);
    }
    signals
}
/// Node on Windows: the C runtime's open flags and the signals libuv emulates.
#[cfg(not(unix))]
fn open_flags() -> Value {
    json!({ "O_CREAT": 256, "O_EXCL": 1024, "O_TRUNC": 512, "O_APPEND": 8 })
}
#[cfg(not(unix))]
fn signals() -> Value {
    json!({ "SIGHUP": 1, "SIGINT": 2, "SIGQUIT": 3, "SIGILL": 4, "SIGABRT": 22, "SIGFPE": 8, "SIGKILL": 9,
        "SIGSEGV": 11, "SIGTERM": 15, "SIGBREAK": 21, "SIGWINCH": 28 })
}
