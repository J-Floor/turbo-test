//! Terminals behind node:tty: whether a descriptor is one, its raw mode and its size.
use std::cell::RefCell;
use std::collections::HashMap;

thread_local! {
    /// The settings each terminal had before raw mode, to put back.
    static ORIGINAL: RefCell<HashMap<i32, libc::termios>> = RefCell::default();
}

fn is_terminal(fd: i32) -> bool {
    // SAFETY: isatty takes any number.
    unsafe { libc::isatty(fd) == 1 }
}

fn checked(status: i32) -> std::io::Result<()> {
    match status {
        0 => Ok(()),
        _ => Err(std::io::Error::last_os_error()),
    }
}

fn settings(fd: i32) -> std::io::Result<libc::termios> {
    // SAFETY: termios is plain numbers, filled by the call.
    unsafe {
        let mut settings: libc::termios = std::mem::zeroed();
        checked(libc::tcgetattr(fd, &mut settings))?;
        Ok(settings)
    }
}

/// libuv's raw mode: output keeps its line ends, input comes byte by byte and unread.
fn raw(mut settings: libc::termios) -> libc::termios {
    settings.c_iflag &= !(libc::BRKINT | libc::ICRNL | libc::INPCK | libc::ISTRIP | libc::IXON);
    settings.c_oflag |= libc::ONLCR;
    settings.c_cflag |= libc::CS8;
    settings.c_lflag &= !(libc::ECHO | libc::ICANON | libc::IEXTEN | libc::ISIG);
    settings.c_cc[libc::VMIN] = 1;
    settings.c_cc[libc::VTIME] = 0;
    settings
}

fn set_raw(fd: i32, on: bool) -> std::io::Result<()> {
    let next = if on {
        let now = settings(fd)?;
        ORIGINAL.with(|all| all.borrow_mut().insert(fd, now));
        raw(now)
    } else {
        match ORIGINAL.with(|all| all.borrow_mut().remove(&fd)) {
            Some(before) => before,
            None => return Ok(()),
        }
    };
    // SAFETY: the settings outlive the call.
    checked(unsafe { libc::tcsetattr(fd, libc::TCSADRAIN, &next) })
}

fn size(fd: i32) -> std::io::Result<[i32; 2]> {
    // SAFETY: winsize is plain numbers, filled by the call.
    unsafe {
        let mut size: libc::winsize = std::mem::zeroed();
        checked(libc::ioctl(fd, libc::TIOCGWINSZ, &mut size))?;
        Ok([size.ws_col.into(), size.ws_row.into()])
    }
}

fn number(scope: &mut v8::PinScope, args: &v8::FunctionCallbackArguments) -> i32 {
    args.get(0).int32_value(scope).unwrap_or(-1)
}

/// native __ttTtyIs(fd)
fn native_is(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    rv.set_bool(is_terminal(number(scope, &args)));
}

/// native __ttTtyRaw(fd, on): 0, or the errno
fn native_raw(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let done = set_raw(number(scope, &args), args.get(1).boolean_value(scope));
    let errno = done.err().and_then(|error| error.raw_os_error());
    rv.set_int32(errno.unwrap_or(0));
}

/// native __ttTtySize(fd): [columns, rows], or undefined
fn native_size(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let Ok(size) = size(number(scope, &args)) else {
        return;
    };
    let numbers = size.map(|n| v8::Integer::new(scope, n).into());
    rv.set(v8::Array::new_with_elements(scope, &numbers).into());
}

pub fn install(scope: &mut v8::PinScope, global: v8::Local<v8::Object>) {
    ORIGINAL.with(|all| all.borrow_mut().clear());
    crate::runner::bind_fn(scope, global, "__ttTtyIs", native_is);
    crate::runner::bind_fn(scope, global, "__ttTtyRaw", native_raw);
    crate::runner::bind_fn(scope, global, "__ttTtySize", native_size);
}
