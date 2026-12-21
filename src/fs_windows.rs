//! Windows halves of fs.utimes / lutimes / futimes, fs.statfs and the chown family, following
//! libuv's win/fs.c: SetFileTime through a handle opened for FILE_WRITE_ATTRIBUTES,
//! GetDiskFreeSpaceW for statfs, and chown / fchown / lchown that succeed without doing anything.
//! The Unix halves are in fs_handles.rs.
use crate::runner::{throw_fs_error, throw_fs_error_at};
use std::fs::{FileTimes, OpenOptions};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::OpenOptionsExt;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const FILE_WRITE_ATTRIBUTES: u32 = 0x100;
const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
const ERROR_PATH_NOT_FOUND: i32 = 3;
const ERROR_ACCESS_DENIED: i32 = 5;
const ERROR_DIRECTORY: i32 = 267;
const ERROR_NOT_A_REPARSE_POINT: i32 = 4390;
const ERROR_SYMLINK_NOT_SUPPORTED: i32 = 1464;

#[link(name = "kernel32")]
extern "system" {
    fn GetDiskFreeSpaceW(
        root: *const u16,
        sectors_per_cluster: *mut u32,
        bytes_per_sector: *mut u32,
        free_clusters: *mut u32,
        total_clusters: *mut u32,
    ) -> i32;
}

fn text(scope: &mut v8::PinScope, args: &v8::FunctionCallbackArguments, index: i32) -> String {
    args.get(index).to_rust_string_lossy(scope)
}

fn number(scope: &mut v8::PinScope, args: &v8::FunctionCallbackArguments, index: i32) -> f64 {
    args.get(index).number_value(scope).unwrap_or(0.0)
}

/// The error with the errno Node reports for the Win32 codes that have one.
fn node_error(error: std::io::Error) -> std::io::Error {
    match error.raw_os_error() {
        Some(ERROR_PATH_NOT_FOUND) => std::io::Error::from_raw_os_error(libc::ENOENT),
        Some(ERROR_ACCESS_DENIED) => std::io::Error::from_raw_os_error(libc::EACCES),
        _ => error,
    }
}

/// libuv's TIME_T_TO_FILETIME: whole 100 ns ticks since the Unix epoch (NaN: EINVAL).
fn system_time(seconds: f64) -> std::io::Result<SystemTime> {
    let invalid = || std::io::Error::from_raw_os_error(libc::EINVAL);
    if !seconds.is_finite() {
        return Err(invalid());
    }
    let ticks = (seconds * 1e7) as i64;
    let span = Duration::from_nanos(ticks.unsigned_abs().saturating_mul(100));
    let moment = if ticks < 0 {
        UNIX_EPOCH.checked_sub(span)
    } else {
        UNIX_EPOCH.checked_add(span)
    };
    moment.ok_or_else(invalid)
}

fn set_times(path: &str, times: FileTimes, nofollow: bool) -> std::io::Result<()> {
    let mut flags = FILE_FLAG_BACKUP_SEMANTICS;
    if nofollow {
        flags |= FILE_FLAG_OPEN_REPARSE_POINT;
    }
    let file = OpenOptions::new()
        .access_mode(FILE_WRITE_ATTRIBUTES)
        .custom_flags(flags)
        .open(path)?;
    file.set_times(times)
}

/// native __fs_utimes(path, atime, mtime, nofollow); lutimes of something that is not a symlink
/// falls back to utimes, as libuv does
pub fn native_utimes(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    _rv: v8::ReturnValue,
) {
    let path = text(scope, &args, 0);
    let (atime, mtime) = (number(scope, &args, 1), number(scope, &args, 2));
    let nofollow = args.get(3).boolean_value(scope);
    let syscall = if nofollow { "lutime" } else { "utime" };
    let result = system_time(atime).and_then(|a| {
        let times = FileTimes::new()
            .set_accessed(a)
            .set_modified(system_time(mtime)?);
        match set_times(&path, times, nofollow) {
            Err(e) if is_not_a_symlink(nofollow, &e) => set_times(&path, times, false),
            other => other,
        }
    });
    if let Err(error) = result {
        throw_fs_error(scope, &node_error(error), syscall, &path);
    }
}

fn is_not_a_symlink(nofollow: bool, error: &std::io::Error) -> bool {
    let code = error.raw_os_error();
    nofollow
        && matches!(
            code,
            Some(ERROR_NOT_A_REPARSE_POINT | ERROR_SYMLINK_NOT_SUPPORTED)
        )
}

/// native __fs_futimes(fd, atime, mtime): this runtime opens no descriptors on Windows, so every
/// descriptor is a bad one
pub fn native_futimes(
    scope: &mut v8::PinScope,
    _args: v8::FunctionCallbackArguments,
    _rv: v8::ReturnValue,
) {
    let error = std::io::Error::from_raw_os_error(libc::EBADF);
    throw_fs_error_at(scope, &error, "futime", None);
}

/// native __fs_chown / __fs_fchown: libuv's Windows chown, fchown and lchown only succeed
pub fn native_chown(
    _scope: &mut v8::PinScope,
    _args: v8::FunctionCallbackArguments,
    _rv: v8::ReturnValue,
) {
}

fn disk_space(path: &Path) -> std::io::Result<[u32; 4]> {
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut out = [0u32; 4];
    let [sectors, bytes, free, total] = &mut out;
    // SAFETY: `wide` is NUL-terminated and the four counters are valid u32 slots, all alive for the call.
    let status = unsafe { GetDiskFreeSpaceW(wide.as_ptr(), sectors, bytes, free, total) };
    if status == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(out)
}

/// libuv's fs__statfs: the path itself, or the directory holding it when it is a file
fn disk_space_of(path: &str) -> std::io::Result<[u32; 4]> {
    let error = match disk_space(Path::new(path)) {
        Ok(space) => return Ok(space),
        Err(error) => error,
    };
    if error.raw_os_error() != Some(ERROR_DIRECTORY) {
        return Err(error);
    }
    let parent = std::path::absolute(path)?.parent().map(Path::to_path_buf);
    parent.map_or(Err(error), |parent| disk_space(&parent))
}

/// native __fs_statfs(path) -> [type, bsize, blocks, bfree, bavail, files, ffree]
pub fn native_statfs(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let path = text(scope, &args, 0);
    match disk_space_of(&path) {
        Ok([sectors, bytes, free, total]) => {
            let fields = [
                0.0,
                f64::from(sectors) * f64::from(bytes),
                f64::from(total),
                f64::from(free),
                f64::from(free),
                0.0,
                0.0,
            ];
            let items: Vec<v8::Local<v8::Value>> = fields
                .iter()
                .map(|v| v8::Number::new(scope, *v).into())
                .collect();
            rv.set(v8::Array::new_with_elements(scope, &items).into());
        }
        Err(error) => throw_fs_error(scope, &node_error(error), "statfs", &path),
    }
}
