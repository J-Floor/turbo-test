//! What a TLS connection runs over: a socket of the system, or a stream of the guest. The guest
//! brings what its stream reads, and takes what is to be written, one batch at a time.
use std::collections::VecDeque;
use std::io::{ErrorKind, Read, Result, Write};
use std::net::TcpStream;

/// As much as a socket's buffer takes: what is more waits until the stream has written.
const MOST: usize = 64 * 1024;

#[derive(Default)]
struct Stream {
    ended: bool,
    output: Vec<u8>,
    /// The guest's stream still writes the last batch.
    writing: bool,
}
enum Below {
    Socket(TcpStream),
    Stream(Stream),
}
pub(crate) struct Wire {
    /// What was read before TLS began, or what the stream has brought.
    ahead: VecDeque<u8>,
    below: Below,
}
impl From<TcpStream> for Wire {
    fn from(socket: TcpStream) -> Self {
        Self {
            ahead: VecDeque::new(),
            below: Below::Socket(socket),
        }
    }
}
impl Wire {
    pub fn of_stream() -> Self {
        Self {
            ahead: VecDeque::new(),
            below: Below::Stream(Stream::default()),
        }
    }
    pub fn socket(&self) -> Option<&TcpStream> {
        match &self.below {
            Below::Socket(socket) => Some(socket),
            Below::Stream(_) => None,
        }
    }
    pub fn feed(&mut self, bytes: &[u8]) {
        self.ahead.extend(bytes);
    }
    /// The stream brings nothing more.
    pub fn end(&mut self) {
        if let Below::Stream(stream) = &mut self.below {
            stream.ended = true;
        }
    }
    /// The next batch for the stream, once the one before is written.
    pub fn outgoing(&mut self) -> Option<Vec<u8>> {
        match &mut self.below {
            Below::Stream(stream) if !stream.writing && !stream.output.is_empty() => {
                stream.writing = true;
                Some(std::mem::take(&mut stream.output))
            }
            _ => None,
        }
    }
    pub fn written(&mut self) {
        if let Below::Stream(stream) = &mut self.below {
            stream.writing = false;
        }
    }
    /// Whether everything is with the stream, or with the system.
    pub fn is_clear(&self) -> bool {
        match &self.below {
            Below::Socket(_) => true,
            Below::Stream(stream) => stream.output.is_empty() && !stream.writing,
        }
    }
    /// Nothing to read, and no end.
    pub fn is_quiet(&self) -> bool {
        let below = match &self.below {
            Below::Socket(socket) => {
                matches!(socket.peek(&mut [0]), Err(error) if error.kind() == ErrorKind::WouldBlock)
            }
            Below::Stream(stream) => !stream.ended,
        };
        self.ahead.is_empty() && below
    }
}
impl Read for Wire {
    fn read(&mut self, bytes: &mut [u8]) -> Result<usize> {
        if !self.ahead.is_empty() {
            return self.ahead.read(bytes);
        }
        match &mut self.below {
            Below::Socket(socket) => socket.read(bytes),
            Below::Stream(Stream { ended: true, .. }) => Ok(0),
            Below::Stream(_) => Err(ErrorKind::WouldBlock.into()),
        }
    }
}
impl Write for Wire {
    fn write(&mut self, bytes: &[u8]) -> Result<usize> {
        let stream = match &mut self.below {
            Below::Socket(socket) => return socket.write(bytes),
            Below::Stream(stream) => stream,
        };
        match bytes.len().min(MOST.saturating_sub(stream.output.len())) {
            0 if !bytes.is_empty() => Err(ErrorKind::WouldBlock.into()),
            size => {
                stream.output.extend(&bytes[..size]);
                Ok(size)
            }
        }
    }
    fn flush(&mut self) -> Result<()> {
        match self.is_clear() {
            true => Ok(()),
            false => Err(ErrorKind::WouldBlock.into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_stream_takes_one_batch_at_a_time_and_no_more_than_its_share() {
        let mut wire = Wire::of_stream();
        assert!(wire.socket().is_none() && wire.is_clear() && wire.is_quiet());
        assert_eq!(wire.write(&[1; MOST + 1]).unwrap(), MOST);
        let full = wire.write(&[1]).unwrap_err();
        assert_eq!(full.kind(), ErrorKind::WouldBlock);
        assert_eq!(wire.outgoing().map(|batch| batch.len()), Some(MOST));
        assert_eq!(wire.write(&[2]).unwrap(), 1);
        assert_eq!(wire.outgoing(), None);
        assert!(wire.flush().is_err());
        wire.written();
        assert_eq!(wire.outgoing(), Some(vec![2]));
        wire.written();
        assert!(wire.flush().is_ok());
    }
    #[test]
    fn what_was_brought_is_read_before_the_end() {
        let mut wire = Wire::of_stream();
        let mut bytes = [0; 2];
        let empty = wire.read(&mut bytes).unwrap_err();
        assert_eq!(empty.kind(), ErrorKind::WouldBlock);
        wire.feed(&[1, 2, 3]);
        wire.end();
        assert!(!wire.is_quiet());
        assert_eq!(wire.read(&mut bytes).unwrap(), 2);
        assert_eq!(wire.read(&mut bytes).unwrap(), 1);
        assert_eq!(wire.read(&mut bytes).unwrap(), 0);
    }
}
