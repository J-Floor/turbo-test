//! The bytes behind process.stdin. The test files of a run share its stdin: a read takes what
//! has arrived and never blocks, so a file that waits does not hold the others up.
use std::cell::Cell;
use std::sync::Mutex;

thread_local! {
    static WAITING: Cell<bool> = const { Cell::new(false) };
}
/// Between the look at the descriptor and the read, no other thread may take the bytes.
static READING: Mutex<()> = Mutex::new(());

#[derive(Debug, PartialEq)]
enum Input {
    /// A terminal: what is typed there is not for the tests.
    Never,
    Later,
    /// The end of the input is no bytes.
    Bytes(Vec<u8>),
}

fn ready(fd: libc::c_int, millis: libc::c_int) -> bool {
    let mut descriptor = libc::pollfd {
        fd,
        events: libc::POLLIN,
        revents: 0,
    };
    // SAFETY: the one descriptor entry outlives the call.
    unsafe { libc::poll(&mut descriptor, 1, millis) > 0 }
}

fn would_block() -> bool {
    std::io::Error::last_os_error().kind() == std::io::ErrorKind::WouldBlock
}

fn take(fd: libc::c_int) -> Input {
    // SAFETY: isatty takes any number.
    if unsafe { libc::isatty(fd) } == 1 {
        return Input::Never;
    }
    let _alone = READING.lock().unwrap_or_else(|error| error.into_inner());
    if !ready(fd, 0) {
        return Input::Later;
    }
    let mut bytes = vec![0; 65536];
    // SAFETY: the buffer holds as many bytes as the call may write.
    let count = unsafe { libc::read(fd, bytes.as_mut_ptr().cast(), bytes.len()) };
    if count < 0 && would_block() {
        return Input::Later;
    }
    // a descriptor that cannot be read (a closed one) has nothing more to give
    bytes.truncate(usize::try_from(count).unwrap_or(0));
    Input::Bytes(bytes)
}

/// native __ttStdinRead(): a Uint8Array (empty at the end), true while nothing has arrived, or
/// false where nothing ever will.
fn native_read(
    scope: &mut v8::PinScope,
    _args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    match take(0) {
        Input::Never => rv.set_bool(false),
        Input::Later => rv.set_bool(true),
        Input::Bytes(bytes) => {
            let len = bytes.len();
            let store = v8::ArrayBuffer::new_backing_store_from_vec(bytes).make_shared();
            let buffer = v8::ArrayBuffer::with_backing_store(scope, &store);
            rv.set(v8::Uint8Array::new(scope, buffer, 0, len).unwrap().into());
        }
    }
}

/// native __ttStdinWait(waiting): a stream waits for input, so timers run in real time.
fn native_wait(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    _rv: v8::ReturnValue,
) {
    WAITING.set(args.get(0).boolean_value(scope));
}

pub fn install(scope: &mut v8::PinScope, global: v8::Local<v8::Object>) {
    // a file that ended while it waited holds nothing for the next one on this thread
    WAITING.set(false);
    crate::runner::bind_fn(scope, global, "__ttStdinRead", native_read);
    crate::runner::bind_fn(scope, global, "__ttStdinWait", native_wait);
}

pub fn has_pending_io() -> bool {
    WAITING.get()
}

/// What the event loop waits for while a stream waits for input.
pub fn descriptor() -> Option<libc::pollfd> {
    has_pending_io().then_some(libc::pollfd {
        fd: 0,
        events: libc::POLLIN,
        revents: 0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pipe_gives_its_bytes_when_they_arrive_and_then_its_end() {
        use std::io::Write;
        use std::os::fd::AsRawFd;
        let (reader, mut writer) = std::io::pipe().unwrap();
        assert_eq!(take(reader.as_raw_fd()), Input::Later);
        writer.write_all(b"typed").unwrap();
        assert_eq!(take(reader.as_raw_fd()), Input::Bytes(b"typed".to_vec()));
        drop(writer);
        // (a child that another test is starting has the pipe open until its program runs)
        let mut end = Input::Later;
        for _ in 0..1000 {
            end = take(reader.as_raw_fd());
            if end != Input::Later {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert_eq!(end, Input::Bytes(Vec::new()));
    }

    #[test]
    fn a_terminal_gives_nothing() {
        let (mut master, mut slave) = (0, 0);
        let none = std::ptr::null_mut();
        // SAFETY: both descriptors are written before the call returns 0.
        let status = unsafe {
            libc::openpty(
                &mut master,
                &mut slave,
                none,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        assert_eq!(status, 0);
        assert_eq!(take(slave), Input::Never);
        unsafe {
            libc::close(master);
            libc::close(slave);
        }
    }
}
