//! What counts as a position in a file, in all forms of read and write.
mod common;
mod modes;

#[test]
fn positions_are_those_of_node() {
    let file = include_str!("data/fs-positions/positions.test.cjs");
    modes::matches_node("fs-positions", &[("positions.test.cjs", file)], 23);
}
