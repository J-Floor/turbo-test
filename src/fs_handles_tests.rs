use super::*;
use libc::{O_APPEND, O_CREAT, O_EXCL, O_RDONLY, O_RDWR, O_SYNC, O_TRUNC, O_WRONLY};

#[test]
fn open_flag_strings_map_like_node_string_to_flags() {
    let write = O_TRUNC | O_CREAT;
    let append = O_APPEND | O_CREAT;
    let cases = [
        ("r", O_RDONLY),
        ("rs", O_RDONLY | O_SYNC),
        ("sr", O_RDONLY | O_SYNC),
        ("r+", O_RDWR),
        ("rs+", O_RDWR | O_SYNC),
        ("sr+", O_RDWR | O_SYNC),
        ("w", write | O_WRONLY),
        ("wx", write | O_WRONLY | O_EXCL),
        ("xw", write | O_WRONLY | O_EXCL),
        ("w+", write | O_RDWR),
        ("wx+", write | O_RDWR | O_EXCL),
        ("xw+", write | O_RDWR | O_EXCL),
        ("a", append | O_WRONLY),
        ("ax", append | O_WRONLY | O_EXCL),
        ("xa", append | O_WRONLY | O_EXCL),
        ("as", append | O_WRONLY | O_SYNC),
        ("sa", append | O_WRONLY | O_SYNC),
        ("a+", append | O_RDWR),
        ("ax+", append | O_RDWR | O_EXCL),
        ("xa+", append | O_RDWR | O_EXCL),
        ("as+", append | O_RDWR | O_SYNC),
        ("sa+", append | O_RDWR | O_SYNC),
    ];
    for (flags, expected) in cases {
        assert_eq!(open_flags(flags), Some(expected), "{flags}");
    }
    for invalid in ["", "zz", "R", "rw", "w++", "x"] {
        assert_eq!(open_flags(invalid), None, "{invalid}");
    }
}

#[test]
fn a_copy_gets_the_source_times_and_its_exact_mode() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let dir = std::env::temp_dir().join(format!("tt-copy-attributes-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let (source, target) = (dir.join("source"), dir.join("target"));
    std::fs::write(&source, "x").unwrap();
    std::fs::write(&target, "y").unwrap();
    std::fs::set_permissions(&source, std::fs::Permissions::from_mode(0o640)).unwrap();
    let output = std::fs::OpenOptions::new()
        .write(true)
        .open(&target)
        .unwrap();
    let meta = std::fs::metadata(&source).unwrap();
    copy_attributes(&output, &meta).unwrap();
    let copied = std::fs::metadata(&target).unwrap();
    assert_eq!(copied.mode() & 0o7777, 0o640);
    assert_eq!(copied.modified().unwrap(), meta.modified().unwrap());
    assert!(!on_smb(&output));
    std::fs::remove_dir_all(&dir).unwrap();
}
