//! Whole databases of `node:sqlite` as bytes and files: `serialize()`, `deserialize()` and
//! `backup()`.

use crate::node_sqlite::{
    bytes_cell, c_text, error_string, sqlite_fault, text, Database, Fault, Request,
};
use rusqlite::ffi;
use serde_json::{json, Value as Json};
use std::ffi::c_int;
use std::rc::Rc;

pub fn serialize(database: &Database, name: &str) -> Result<Json, Fault> {
    let name = c_text(name);
    let mut size = 0;
    // SAFETY: the connection is open; the bytes are ours to free, after they are copied.
    unsafe {
        let bytes = ffi::sqlite3_serialize(database.handle(), name.as_ptr(), &mut size, 0);
        if bytes.is_null() && size != 0 {
            return Err(database.fault());
        }
        let copy = match bytes.is_null() {
            true => bytes_cell(&[]),
            false => bytes_cell(std::slice::from_raw_parts(bytes, size as usize)),
        };
        ffi::sqlite3_free(bytes.cast());
        Ok(copy)
    }
}

pub fn is_in_transaction(database: &Database, name: &str) -> bool {
    let name = c_text(name);
    // SAFETY: the connection is open. The state is negative when there is no such database.
    let state = unsafe { ffi::sqlite3_txn_state(database.handle(), name.as_ptr()) };
    state > ffi::SQLITE_TXN_NONE
}

/// Replace a database of the connection by `bytes`. The caller has made sure that nothing reads it.
pub fn deserialize(database: &Database, name: &str, bytes: &[u8]) -> Result<(), Fault> {
    let name = c_text(name);
    let size = bytes.len();
    let flags = ffi::SQLITE_DESERIALIZE_FREEONCLOSE | ffi::SQLITE_DESERIALIZE_RESIZEABLE;
    // SAFETY: SQLite owns the copy from the call on, also when it fails; the memory is its own.
    let code = unsafe {
        let copy = ffi::sqlite3_malloc64(size as u64).cast::<u8>();
        if copy.is_null() {
            return Err(Fault::sqlite(
                ffi::SQLITE_NOMEM,
                error_string(ffi::SQLITE_NOMEM),
            ));
        }
        copy.copy_from_nonoverlapping(bytes.as_ptr(), size);
        let (length, flags) = (size as i64, flags as _);
        ffi::sqlite3_deserialize(
            database.handle(),
            name.as_ptr(),
            copy,
            length,
            length,
            flags,
        )
    };
    database.check(code)
}

/// A running `backup()`. The source stays open until it ends, also when it is closed meanwhile.
pub struct Backup {
    handle: *mut ffi::sqlite3_backup,
    destination: *mut ffi::sqlite3,
    source: Rc<Database>,
    /// The database of the source connection, such as `main`.
    name: String,
}

impl Drop for Backup {
    fn drop(&mut self) {
        // SAFETY: both are released once, here; either may be null, which SQLite accepts.
        unsafe {
            if !self.handle.is_null() {
                ffi::sqlite3_backup_finish(self.handle);
            }
            ffi::sqlite3_close(self.destination);
        }
    }
}

impl Backup {
    pub fn start(source: Rc<Database>, request: &Request) -> Result<Backup, Fault> {
        let location = c_text(text(request, "location"));
        let (from, to) = (text(request, "source"), text(request, "target"));
        let flags = ffi::SQLITE_OPEN_READWRITE | ffi::SQLITE_OPEN_CREATE | ffi::SQLITE_OPEN_URI;
        let mut backup = Backup {
            handle: std::ptr::null_mut(),
            destination: std::ptr::null_mut(),
            source: source.clone(),
            name: from.to_string(),
        };
        let out = &mut backup.destination;
        // SAFETY: the strings end with a null character; `backup` releases what is opened.
        let code = unsafe { ffi::sqlite3_open_v2(location.as_ptr(), out, flags, std::ptr::null()) };
        if code == ffi::SQLITE_OK {
            let (from, to) = (c_text(from), c_text(to));
            backup.handle = unsafe {
                let destination = backup.destination;
                ffi::sqlite3_backup_init(destination, to.as_ptr(), source.handle(), from.as_ptr())
            };
        }
        if backup.handle.is_null() {
            return Err(sqlite_fault(backup.destination));
        }
        Ok(backup)
    }

    /// Whether it reads the database `name` of a connection.
    pub fn copies(&self, database: &Database, name: &str) -> bool {
        // (as SQLite gets them, which ends a name at a null character)
        let (own, other) = (c_text(&self.name), c_text(name));
        let same = own.as_bytes().eq_ignore_ascii_case(other.as_bytes());
        same && std::ptr::eq(&*self.source, database)
    }

    /// Copy `pages` more pages. A locked database is tried again.
    pub fn step(&self, pages: c_int) -> Result<Json, Fault> {
        // SAFETY: `start` made both handles, and they are open until `Drop`.
        let (code, remaining, total) = unsafe {
            (
                ffi::sqlite3_backup_step(self.handle, pages),
                ffi::sqlite3_backup_remaining(self.handle),
                ffi::sqlite3_backup_pagecount(self.handle),
            )
        };
        match code {
            ffi::SQLITE_DONE => {}
            ffi::SQLITE_OK | ffi::SQLITE_BUSY | ffi::SQLITE_LOCKED if remaining != 0 => {}
            ffi::SQLITE_OK | ffi::SQLITE_BUSY | ffi::SQLITE_LOCKED => {
                return Err(sqlite_fault(self.destination));
            }
            _ => return Err(Fault::sqlite(code, error_string(code))),
        }
        Ok(json!({"totalPages": total, "remainingPages": remaining}))
    }
}
