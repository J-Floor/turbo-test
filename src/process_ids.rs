//! process.getuid and its kin, and process.kill.
use std::collections::BTreeSet;

fn groups() -> Vec<libc::gid_t> {
    // SAFETY: a zero count asks for the number of groups only.
    let count = unsafe { libc::getgroups(0, std::ptr::null_mut()) };
    let mut groups = vec![0; usize::try_from(count).unwrap_or(0)];
    // SAFETY: the buffer holds `count` ids.
    let filled = unsafe { libc::getgroups(count, groups.as_mut_ptr()) };
    groups.truncate(usize::try_from(filled).unwrap_or(0));
    groups
}

/// native __ttProcessIds(): [uid, euid, gid, egid, ...the supplementary groups with egid]
pub fn native_ids(
    scope: &mut v8::PinScope,
    _args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    // SAFETY: these calls read this process's ids and cannot fail.
    let [uid, euid] = unsafe { [libc::getuid(), libc::geteuid()] };
    let [gid, egid] = unsafe { [libc::getgid(), libc::getegid()] };
    let mut listed = groups();
    if !listed.contains(&egid) {
        listed.push(egid);
    }
    let ids = [uid, euid, gid, egid].into_iter().chain(listed);
    let ids = ids
        .map(|id| v8::Integer::new_from_unsigned(scope, id).into())
        .collect::<Vec<v8::Local<v8::Value>>>();
    rv.set(v8::Array::new_with_elements(scope, &ids).into());
}

/// Linux takes a thread's id for its process.
fn is_own_thread(pid: libc::pid_t) -> bool {
    cfg!(target_os = "linux") && std::path::Path::new(&format!("/proc/self/task/{pid}")).exists()
}

/// The targets that take the runner itself with them: this process, and its group by any name.
fn reaches_runner(pid: libc::pid_t) -> bool {
    let own = libc::pid_t::try_from(std::process::id()).unwrap_or(0);
    // SAFETY: getpgrp cannot fail.
    let group = unsafe { libc::getpgrp() };
    BTreeSet::from([0, -1, own, -own, -group]).contains(&pid) || is_own_thread(pid)
}

/// native __ttKill(pid, signal): 0, an errno, or -1 when the signal would end the test run.
pub fn native_kill(
    scope: &mut v8::PinScope,
    args: v8::FunctionCallbackArguments,
    mut rv: v8::ReturnValue,
) {
    let pid = args.get(0).int32_value(scope).unwrap_or(0);
    let signal = args.get(1).int32_value(scope).unwrap_or(0);
    if signal != 0 && reaches_runner(pid) {
        rv.set_int32(-1);
        return;
    }
    // SAFETY: kill(2) takes any numbers and reports a bad one.
    let status = unsafe { libc::kill(pid, signal) };
    let error = std::io::Error::last_os_error();
    rv.set_int32(if status == 0 {
        0
    } else {
        error.raw_os_error().unwrap_or(libc::EINVAL)
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_name_of_the_runner_is_known_and_no_other_process_is() {
        let own = libc::pid_t::try_from(std::process::id()).unwrap();
        for pid in [0, -1, own, -own] {
            assert!(reaches_runner(pid), "{pid}");
        }
        #[cfg(target_os = "linux")]
        std::thread::spawn(|| {
            // SAFETY: gettid cannot fail.
            assert!(reaches_runner(unsafe { libc::gettid() }));
        })
        .join()
        .unwrap();
        assert!(!reaches_runner(1));
    }
}
