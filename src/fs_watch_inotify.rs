//! Watches on Linux: one inotify descriptor for a test thread, which the drive loop polls beside its
//! sockets and reads itself, as libuv does. So an event is there in the first turn after the call that
//! caused it, and the events of all watches come in one order.
//!
//! The key of a watch is its watch descriptor. The kernel gives the same one for every path to a
//! file, so the watchers of a file share it, and a new one for a file that was made anew.
use super::{byte_text, QUEUE};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::CString;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::path::Path;

/// A watch covers one folder; the guest watches those below it.
pub const RECURSIVE: bool = false;

const CONTENT: u32 = libc::IN_ATTRIB | libc::IN_MODIFY;
/// What libuv asks for: no reads, opens or closes.
const EVENTS: u32 = CONTENT
    | libc::IN_CREATE
    | libc::IN_DELETE
    | libc::IN_DELETE_SELF
    | libc::IN_MOVE_SELF
    | libc::IN_MOVED_FROM
    | libc::IN_MOVED_TO;

#[derive(Default)]
struct Table {
    inotify: Option<OwnedFd>,
    /// The last part of the path that a watch was opened with first: an event about the watched file
    /// itself carries no name, and libuv gives this one.
    names: HashMap<i32, String>,
    queue: Vec<Value>,
}

thread_local! { static TABLE: RefCell<Table> = RefCell::new(Table::default()); }

fn checked(result: i32) -> io::Result<i32> {
    if result < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(result)
}

impl Table {
    fn descriptor(&mut self) -> io::Result<i32> {
        if let Some(inotify) = &self.inotify {
            return Ok(inotify.as_raw_fd());
        }
        // SAFETY: the call has no pointers, and the descriptor it returns is owned by nobody yet.
        let inotify = unsafe {
            let fd = checked(libc::inotify_init1(libc::IN_NONBLOCK | libc::IN_CLOEXEC))?;
            OwnedFd::from_raw_fd(fd)
        };
        Ok(self.inotify.insert(inotify).as_raw_fd())
    }

    fn add(&mut self, path: &Path, given: &str) -> io::Result<i32> {
        let text = CString::new(path.as_os_str().as_bytes())?;
        let inotify = self.descriptor()?;
        // SAFETY: `text` is a C string that outlives the call.
        let key = checked(unsafe { libc::inotify_add_watch(inotify, text.as_ptr(), EVENTS) })?;
        self.names.entry(key).or_insert_with(|| {
            let bytes = given.as_bytes();
            let start = bytes.iter().rposition(|&byte| byte == b'/');
            byte_text(&bytes[start.map_or(0, |at| at + 1)..])
        });
        Ok(key)
    }

    /// Takes over what the kernel has queued. A writer that never stops ends no read, hence the bound.
    fn fill(&mut self) {
        let Some(inotify) = self.inotify.as_ref().map(AsRawFd::as_raw_fd) else {
            return;
        };
        let mut buffer = [0u8; 16 * 1024];
        while self.queue.len() < QUEUE {
            // SAFETY: the buffer is valid for its length.
            let size = unsafe { libc::read(inotify, buffer.as_mut_ptr().cast(), buffer.len()) };
            let Ok(size @ 1..) = usize::try_from(size) else {
                return;
            };
            let names = &self.names;
            self.queue
                .extend(Events(&buffer[..size]).filter_map(|event| event.for_guest(names)));
        }
    }
}

struct Event<'a> {
    key: i32,
    mask: u32,
    /// Empty for the watched file or folder itself.
    name: &'a [u8],
}

impl Event<'_> {
    /// None for a watch that has been closed, and for the note that the kernel's queue was full.
    fn for_guest(&self, names: &HashMap<i32, String>) -> Option<Value> {
        let own = names.get(&self.key)?;
        let kind = if self.mask & !CONTENT == 0 {
            "change"
        } else {
            "rename"
        };
        if self.name.is_empty() {
            return Some(json!([self.key, kind, own]));
        }
        Some(json!([self.key, kind, byte_text(self.name)]))
    }
}

/// The `inotify_event`s of one read: four numbers of 32 bits (watch, mask, cookie, length of the
/// name), then the name, filled up with zeros.
struct Events<'a>(&'a [u8]);

impl<'a> Iterator for Events<'a> {
    type Item = Event<'a>;

    fn next(&mut self) -> Option<Event<'a>> {
        let (head, rest) = self.0.split_first_chunk::<16>()?;
        let number = |at: usize| [head[at], head[at + 1], head[at + 2], head[at + 3]];
        let (name, rest) = rest.split_at_checked(u32::from_ne_bytes(number(12)) as usize)?;
        self.0 = rest;
        let end = name.iter().position(|&byte| byte == 0);
        Some(Event {
            key: i32::from_ne_bytes(number(0)),
            mask: u32::from_ne_bytes(number(4)),
            name: &name[..end.unwrap_or(name.len())],
        })
    }
}

pub fn has_pending_io() -> bool {
    TABLE.with(|table| !table.borrow().names.is_empty())
}

/// What ends the wait of the drive loop.
pub fn descriptor() -> Option<libc::pollfd> {
    TABLE.with(|table| {
        table.borrow().inotify.as_ref().map(|inotify| libc::pollfd {
            fd: inotify.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        })
    })
}

/// Whether an event waits for the guest.
pub fn has_events() -> bool {
    TABLE.with(|table| {
        let mut table = table.borrow_mut();
        table.fill();
        !table.queue.is_empty()
    })
}

pub fn reset() {
    TABLE.with(|table| *table.borrow_mut() = Table::default());
}

pub fn open(path: &Path, given: &str, _recursive: bool) -> io::Result<i64> {
    TABLE.with(|table| table.borrow_mut().add(path, given).map(i64::from))
}

pub fn close(key: i64) {
    TABLE.with(|table| {
        let mut table = table.borrow_mut();
        let Some(key) = i32::try_from(key)
            .ok()
            .filter(|key| table.names.remove(key).is_some())
        else {
            return;
        };
        if let Some(inotify) = &table.inotify {
            // it fails for a file that is gone, whose watch the kernel has removed
            // SAFETY: the call has no pointers.
            unsafe { libc::inotify_rm_watch(inotify.as_raw_fd(), key) };
        }
    });
}

pub fn read() -> Vec<Value> {
    TABLE.with(|table| std::mem::take(&mut table.borrow_mut().queue))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(key: i32, mask: u32, name: &[u8]) -> Vec<u8> {
        let mut bytes = key.to_ne_bytes().to_vec();
        for number in [mask, 0, name.len() as u32] {
            bytes.extend(number.to_ne_bytes());
        }
        bytes.extend(name);
        bytes
    }

    fn guest_events(bytes: &[u8]) -> Vec<Value> {
        let names = HashMap::from([(1, "own".to_string())]);
        Events(bytes)
            .filter_map(|event| event.for_guest(&names))
            .collect()
    }

    #[test]
    fn events_are_read_one_after_the_other() {
        let mut bytes = raw(1, libc::IN_CREATE, b"a.txt\0\0\0");
        bytes.extend(raw(1, libc::IN_MODIFY, b""));
        bytes.extend(raw(1, libc::IN_IGNORED, b""));
        assert_eq!(
            guest_events(&bytes),
            [
                json!([1, "rename", "a.txt"]),
                json!([1, "change", "own"]),
                json!([1, "rename", "own"])
            ]
        );
    }

    #[test]
    fn a_full_kernel_queue_a_closed_watch_and_half_an_event_are_nothing() {
        let mut bytes = raw(-1, libc::IN_Q_OVERFLOW, b"");
        bytes.extend(raw(2, libc::IN_MODIFY, b""));
        bytes.extend(&raw(1, libc::IN_CREATE, b"a.txt\0\0\0")[..20]);
        assert!(guest_events(&bytes).is_empty());
    }

    /// The last event once the kernel has let go of the folder: a child that another test is starting
    /// has it open until its program runs.
    fn event_of_its_own(key: i64) -> Option<Value> {
        let mut last = None;
        for _ in 0..1000 {
            if has_events() {
                last = read().pop();
            }
            if last == Some(json!([key, "rename", ""])) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        last
    }

    #[test]
    fn an_event_is_there_as_soon_as_the_call_that_caused_it_is_back() {
        let folder = std::env::temp_dir().join(format!("inotify-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let key = open(&folder, "given/", false).unwrap();
        assert_eq!(open(&folder, "later", false).unwrap(), key);
        assert!(has_pending_io() && descriptor().is_some() && !has_events());
        for at in 0..100 {
            let name = format!("made-{at}");
            std::fs::create_dir(folder.join(&name)).unwrap();
            assert!(has_events());
            assert_eq!(read(), [json!([key, "rename", name])]);
        }
        std::fs::remove_dir_all(&folder).unwrap();
        // about the folder itself: the last part of the path given first, which is empty
        assert_eq!(event_of_its_own(key), Some(json!([key, "rename", ""])));
        close(key);
        close(key);
        assert!(!has_pending_io() && !has_events());
        reset();
        assert!(descriptor().is_none());
    }
}
