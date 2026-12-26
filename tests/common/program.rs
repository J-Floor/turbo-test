//! A program that a test writes and runs (the unit tests use this file too).
use std::path::Path;
use std::process::Command;

/// Write the script `text` to `path`, executable. A shell writes it: while this process has it
/// open for writing, a process that another test starts holds it open too, and until that one runs
/// its own program the script does not start ("Text file busy").
pub fn write(path: &Path, text: &str) {
    let status = Command::new("/bin/sh")
        .args(["-c", r#"printf '%s' "$1" > "$0" && chmod 755 "$0""#])
        .args([path.as_os_str(), text.as_ref()])
        .status();
    assert!(status.unwrap().success());
}
