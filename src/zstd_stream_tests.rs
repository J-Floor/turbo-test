use super::*;
use crate::zlib_stream::write;

fn options(strict: bool) -> ZstdOptions {
    ZstdOptions {
        strict,
        ..ZstdOptions::default()
    }
}

fn run(mode: u32, strict: bool, input: &[u8]) -> Result<Vec<u8>, ZlibError> {
    write(open(mode, &[], &options(strict))?, input, FINISH)
}

/// The frame Node writes for a hundred `x`: its header announces the size.
const FRAME: [u8; 17] = [
    0x28, 0xb5, 0x2f, 0xfd, 0x20, 0x64, 0x45, 0x00, 0x00, 0x10, 0x78, 0x78, 0x01, 0x00, 0x3f, 0x01,
    0x2c,
];

#[test]
fn decompresses_nodes_frame_and_writes_one_that_reads_back() {
    assert_eq!(run(ZSTD_DECOMPRESS, true, &FRAME).unwrap(), [b'x'; 100]);
    let packed = run(ZSTD_COMPRESS, true, &[b'x'; 100]).unwrap();
    assert_eq!(run(ZSTD_DECOMPRESS, true, &packed).unwrap(), [b'x'; 100]);
}

#[test]
fn large_input_in_pieces_round_trips() {
    let data: Vec<u8> = (0..1_000_000u32).map(|n| (n % 251) as u8).collect();
    let packer = open(ZSTD_COMPRESS, &[], &options(true)).unwrap();
    let mut packed = write(packer, &data[..500_000], NO_FLUSH).unwrap();
    packed.extend(write(packer, &data[500_000..], 2).unwrap());
    packed.extend(write(packer, &[], FINISH).unwrap());
    let reader = open(ZSTD_DECOMPRESS, &[], &options(true)).unwrap();
    let mut out = Vec::new();
    for piece in packed.chunks(7) {
        out.extend(write(reader, piece, NO_FLUSH).unwrap());
    }
    out.extend(write(reader, &[], FINISH).unwrap());
    assert_eq!(out, data);
}

#[test]
fn output_comes_in_pieces() {
    let data = vec![7; 300_000];
    let mut input = data.clone();
    for mode in [ZSTD_COMPRESS, ZSTD_DECOMPRESS] {
        let id = open(mode, &[], &options(true)).unwrap();
        let mut out = Vec::new();
        let mut piece = Some(crate::zlib_stream::write_part(id, input, FINISH, 64).unwrap());
        while let Some(bytes) = piece {
            assert!(bytes.len() <= 64);
            out.extend(bytes);
            piece = crate::zlib_stream::read_part(id, 64).unwrap();
        }
        input = out;
    }
    assert!(input == data);
}

#[test]
fn strictness_decides_on_later_frames_and_cut_input() {
    let two = [FRAME, FRAME].concat();
    assert_eq!(run(ZSTD_DECOMPRESS, true, &two).unwrap().len(), 200);
    assert_eq!(run(ZSTD_DECOMPRESS, false, &two).unwrap().len(), 100);
    let junk = [&FRAME[..], b"junk"].concat();
    assert_eq!(run(ZSTD_DECOMPRESS, true, &junk).unwrap().len(), 100);
    for cut in [&FRAME[..0], &FRAME[..3], &FRAME[..14]] {
        assert_eq!(
            run(ZSTD_DECOMPRESS, true, cut),
            Err(ZlibError::Truncated),
            "{cut:?}"
        );
        assert!(run(ZSTD_DECOMPRESS, false, cut).is_ok(), "{cut:?}");
    }
}

fn node_code(result: Result<impl std::fmt::Debug, ZlibError>) -> String {
    result.unwrap_err().node().1
}

#[test]
fn every_node_parameter_is_taken_and_others_fail_like_nodes_init() {
    for key in [101, 102, 103, 104, 105, 106, 107, 161, 162, 163, 164] {
        assert!(compression_parameter(key, 1).is_some(), "{key}");
    }
    for key in [100, 160, 200, 201, 202, 400, 401, 402] {
        let params = [(key, 1)];
        assert!(
            open(ZSTD_COMPRESS, &params, &options(true)).is_ok(),
            "{key}"
        );
    }
    assert!(open(ZSTD_COMPRESS, &[(107, 0)], &options(true)).is_ok());
    for params in [[(150, 1)], [(101, 99)], [(107, 10)]] {
        let opened = open(ZSTD_COMPRESS, &params, &options(true));
        assert_eq!(node_code(opened), "ERR_ZLIB_INITIALIZATION_FAILED");
    }
    assert!(open(ZSTD_DECOMPRESS, &[(100, 20)], &options(true)).is_ok());
    let opened = open(ZSTD_DECOMPRESS, &[(5, 1)], &options(true));
    assert_eq!(node_code(opened), "ERR_ZLIB_INITIALIZATION_FAILED");
    assert_eq!(open(3, &[], &options(true)), Err(ZlibError::Mode));
}

#[test]
fn corrupt_input_and_a_wrong_pledged_size_carry_zstds_code() {
    assert_eq!(
        run(ZSTD_DECOMPRESS, true, b"hello world")
            .unwrap_err()
            .node(),
        (
            "Unknown frame descriptor",
            "ZSTD_error_prefix_unknown".to_string(),
            Some(10)
        )
    );
    let pledged = ZstdOptions {
        pledged: Some(4),
        ..options(true)
    };
    let handle = open(ZSTD_COMPRESS, &[], &pledged).unwrap();
    assert_eq!(
        node_code(write(handle, b"abc", FINISH)),
        "ZSTD_error_srcSize_wrong"
    );
    // Node 22 leaves input given whole unchecked.
    let loose = ZstdOptions {
        pledged: Some(4),
        ..options(false)
    };
    let handle = open(ZSTD_COMPRESS, &[], &loose).unwrap();
    assert!(write(handle, b"abc", FINISH).is_ok());
}

#[test]
fn a_dictionary_serves_both_directions() {
    let with_dictionary = ZstdOptions {
        dictionary: b"hello world hello".to_vec(),
        ..options(true)
    };
    let go = |mode, input: &[u8]| {
        write(open(mode, &[], &with_dictionary).unwrap(), input, FINISH).unwrap()
    };
    let packed = go(ZSTD_COMPRESS, b"hello world");
    assert_eq!(go(ZSTD_DECOMPRESS, &packed), b"hello world");
}

#[test]
fn a_limited_decompressor_stops_before_its_output_passes_the_limit() {
    let packed = run(ZSTD_COMPRESS, true, &vec![b'a'; 1_000_000]).unwrap();
    let reader = open(ZSTD_DECOMPRESS, &[], &options(true)).unwrap();
    crate::zlib_stream::limit(reader, 1000);
    let error = write(reader, &packed, FINISH).unwrap_err();
    assert_eq!(error.node().1, "ERR_BUFFER_TOO_LARGE");
}
