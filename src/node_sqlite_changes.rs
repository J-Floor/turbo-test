//! Sessions and changesets of `node:sqlite`: `createSession()`, `Session` and
//! `applyChangeset()`.

use crate::node_sqlite::{bytes_cell, c_text, error_string, text, Database, Fault, Request};
use crate::node_sqlite_callbacks::{call, call_from_sqlite, Inside, Scope};
use crate::node_sqlite_statement::{bytes_at, Busy};
use rusqlite::ffi;
use serde_json::{json, Value as Json};
use std::cell::Cell;
use std::ffi::{c_char, c_int, c_void, CStr};
use std::ptr::NonNull;
use std::rc::Rc;

const ABORT: c_int = 2; // SQLITE_CHANGESET_ABORT

/// SQLite's own session and change, which are only pointed at. rusqlite declares the functions
/// below with bindgen alone, and that needs the headers of clang.
#[repr(C)]
pub struct RawSession([u8; 0]);

type Generate = unsafe extern "C" fn(*mut RawSession, *mut c_int, *mut *mut c_void) -> c_int;
type Filter = unsafe extern "C" fn(*mut c_void, *const c_char) -> c_int;
type Conflict = unsafe extern "C" fn(*mut c_void, c_int, *mut c_void) -> c_int;

#[cfg(sqlite_sessions)]
extern "C" {
    fn sqlite3session_create(
        database: *mut ffi::sqlite3,
        name: *const c_char,
        session: *mut *mut RawSession,
    ) -> c_int;
    fn sqlite3session_delete(session: *mut RawSession);
    fn sqlite3session_attach(session: *mut RawSession, table: *const c_char) -> c_int;
    fn sqlite3session_changeset(
        session: *mut RawSession,
        length: *mut c_int,
        changes: *mut *mut c_void,
    ) -> c_int;
    fn sqlite3session_patchset(
        session: *mut RawSession,
        length: *mut c_int,
        changes: *mut *mut c_void,
    ) -> c_int;
    fn sqlite3changeset_apply(
        database: *mut ffi::sqlite3,
        length: c_int,
        changes: *mut c_void,
        filter: Option<Filter>,
        conflict: Option<Conflict>,
        context: *mut c_void,
    ) -> c_int;
}

/// So that a build without them links; `supported` answers before any is called.
#[cfg(not(sqlite_sessions))]
mod missing {
    use super::*;

    pub unsafe extern "C" fn sqlite3session_create(
        _: *mut ffi::sqlite3,
        _: *const c_char,
        _: *mut *mut RawSession,
    ) -> c_int {
        ffi::SQLITE_MISUSE
    }
    pub unsafe extern "C" fn sqlite3session_delete(_: *mut RawSession) {}
    pub unsafe extern "C" fn sqlite3session_attach(_: *mut RawSession, _: *const c_char) -> c_int {
        ffi::SQLITE_MISUSE
    }
    pub unsafe extern "C" fn sqlite3session_changeset(
        _: *mut RawSession,
        _: *mut c_int,
        _: *mut *mut c_void,
    ) -> c_int {
        ffi::SQLITE_MISUSE
    }
    pub unsafe extern "C" fn sqlite3session_patchset(
        _: *mut RawSession,
        _: *mut c_int,
        _: *mut *mut c_void,
    ) -> c_int {
        ffi::SQLITE_MISUSE
    }
    pub unsafe extern "C" fn sqlite3changeset_apply(
        _: *mut ffi::sqlite3,
        _: c_int,
        _: *mut c_void,
        _: Option<Filter>,
        _: Option<Conflict>,
        _: *mut c_void,
    ) -> c_int {
        ffi::SQLITE_MISUSE
    }
}
#[cfg(not(sqlite_sessions))]
use missing::*;

fn supported() -> Result<(), Fault> {
    if cfg!(sqlite_sessions) {
        return Ok(());
    }
    let text = "this build of turbo-test has no sessions in its SQLite";
    Err(Fault::state(text))
}

pub struct Session {
    handle: NonNull<RawSession>,
    /// The connection cannot close before `Drop` has deleted the session.
    pub database: Rc<Database>,
    owner: Option<v8::Weak<v8::Value>>,
    busy: Cell<bool>,
}

impl Drop for Session {
    fn drop(&mut self) {
        // SAFETY: the handle is deleted once, here, and `database` is still open.
        unsafe { sqlite3session_delete(self.handle.as_ptr()) };
    }
}

impl Session {
    pub fn create(database: Rc<Database>, request: &Request) -> Result<Session, Fault> {
        supported()?;
        let mut handle = std::ptr::null_mut();
        let name = c_text(text(request, "db"));
        // SAFETY: the connection is open and `name` ends with a null character.
        database.check(unsafe {
            sqlite3session_create(database.handle(), name.as_ptr(), &mut handle)
        })?;
        let handle = NonNull::new(handle).ok_or_else(|| database.fault())?;
        let session = Session {
            handle,
            database,
            owner: request.values.owner.clone(),
            busy: Cell::new(false),
        };
        session.attach(text(request, "table"))?;
        Ok(session)
    }

    /// Record the changes of `table`, or of every table when it is empty.
    fn attach(&self, table: &str) -> Result<(), Fault> {
        let name = c_text(table);
        let table = match table {
            "" => std::ptr::null(),
            _ => name.as_ptr(),
        };
        // SAFETY: the session is open, and SQLite copies the name.
        let code = unsafe { sqlite3session_attach(self.handle.as_ptr(), table) };
        self.database.check(code)
    }

    pub fn is_abandoned(&self) -> bool {
        !self.is_busy() && self.owner.as_ref().is_some_and(v8::Weak::is_empty)
    }

    pub fn is_busy(&self) -> bool {
        self.busy.get()
    }

    pub fn changes(&self, as_patchset: bool) -> Result<Json, Fault> {
        let generate: Generate = if as_patchset {
            sqlite3session_patchset
        } else {
            sqlite3session_changeset
        };
        let _busy = Busy::of(&self.busy);
        let (mut length, mut start) = (0, std::ptr::null_mut());
        // SAFETY: the session is open; the bytes are ours to free, after they are copied.
        unsafe {
            let code = generate(self.handle.as_ptr(), &mut length, &mut start);
            let changes = self
                .database
                .check(code)
                .map(|()| bytes_cell(bytes_at(start.cast(), length)));
            ffi::sqlite3_free(start);
            changes
        }
    }
}

struct Handlers {
    conflict: Option<v8::Global<v8::Function>>,
    filter: Option<v8::Global<v8::Function>>,
}

fn ask<'s>(
    scope: &mut Scope<'s, '_>,
    function: &v8::Global<v8::Function>,
    argument: v8::Local<v8::Value>,
) -> Option<v8::Local<'s, v8::Value>> {
    let receiver = v8::null(scope).into();
    call(scope, function, receiver, &[argument])
}

/// Whether to apply the changes of a table.
unsafe extern "C" fn filter(handlers: *mut c_void, table: *const c_char) -> c_int {
    let handlers = &*handlers.cast::<Handlers>();
    let wanted = call_from_sqlite(|scope| {
        let name = v8::String::new(scope, &CStr::from_ptr(table).to_string_lossy())?;
        let answer = ask(scope, handlers.filter.as_ref()?, name.into())?;
        Some(answer.boolean_value(scope))
    });
    c_int::from(wanted.unwrap_or(false))
}

/// What to do with a change that does not fit. SQLite refuses an answer that is not one of its
/// constants, such as the -1 for a value that is not an integer.
unsafe extern "C" fn conflict(handlers: *mut c_void, kind: c_int, _change: *mut c_void) -> c_int {
    let handlers = &*handlers.cast::<Handlers>();
    let Some(function) = &handlers.conflict else {
        return ABORT;
    };
    let answer = call_from_sqlite(|scope| {
        let kind = v8::Integer::new(scope, kind);
        let answer = ask(scope, function, kind.into())?;
        let integer = v8::Local::<v8::Int32>::try_from(answer);
        Some(integer.map_or(-1, |integer| integer.value()))
    });
    answer.unwrap_or(ABORT)
}

/// True when the changeset is applied, false when a conflict ended it.
pub fn apply(database: &Database, changeset: &[u8], request: &Request) -> Result<Json, Fault> {
    supported()?;
    let mut handlers = Handlers {
        conflict: request.values.function(0),
        filter: request.values.function(1),
    };
    let _inside = Inside::of(&database.depth);
    // SAFETY: the connection is open, SQLite only reads the changeset, and `handlers` outlives
    // the call.
    let code = unsafe {
        sqlite3changeset_apply(
            database.handle(),
            changeset.len() as c_int,
            changeset.as_ptr() as *mut c_void,
            handlers.filter.is_some().then_some(filter as Filter),
            Some(conflict),
            std::ptr::from_mut(&mut handlers).cast(),
        )
    };
    match code {
        ffi::SQLITE_OK => Ok(json!(true)),
        ffi::SQLITE_ABORT => Ok(json!(false)),
        _ => Err(Fault {
            sqlite: Some((code, None)),
            ..Fault::new("Error", "ERR_SQLITE_ERROR", error_string(code))
        }),
    }
}
