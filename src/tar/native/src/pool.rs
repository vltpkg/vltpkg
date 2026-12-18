//! A pool of native threads that place packages, and the queue of
//! results the JavaScript side drains.
//!
//! JavaScript submits a job and gets nothing back. When a job is done
//! its result goes on the `done` list, and one byte is written to a
//! socket whose other end the event loop watches. JavaScript wakes up
//! and calls `drain` to collect every result that is ready. A
//! `node:ffi` callback cannot be used for this, because it may only
//! be called on the thread that created it.

use crate::error::Error;
use crate::inflate::max_unpacked_bytes;
use crate::link::{link_from_store, Placed};
use crate::unpack::{unpack, unpack_file};
use std::collections::VecDeque;
use std::os::fd::RawFd;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, Condvar, Mutex};

pub enum Job {
    Unpack {
        id: u32,
        data: Vec<u8>,
        target: String,
        is_brotli: bool,
        sub: String,
    },
    UnpackFile {
        id: u32,
        file: String,
        offset: i64,
        target: String,
        is_brotli: bool,
        sub: String,
    },
    Link {
        id: u32,
        store_entry: String,
        target: String,
        copy: bool,
    },
}

/// What a finished job reports. The numbers are part of the ABI: the
/// JavaScript side reads them.
#[derive(Debug, PartialEq, Clone, Copy)]
#[repr(u32)]
pub enum Status {
    /// An unpack finished.
    Unpacked = 0,
    /// The job failed. The payload is `code`, a newline, the message.
    Failed = 1,
    /// A store entry was hardlinked.
    Linked = 2,
    /// A store entry was copied.
    Copied = 3,
    /// A store miss: nothing was placed.
    Missed = 4,
}

pub struct Done {
    pub id: u32,
    pub status: Status,
    pub payload: String,
}

struct Queue {
    jobs: VecDeque<Job>,
    closed: bool,
}

pub struct Pool {
    queue: Mutex<Queue>,
    wake: Condvar,
    done: Mutex<Vec<Done>>,
    /// The end the event loop reads. JavaScript owns and closes it.
    read_fd: RawFd,
    /// The end the workers write a byte to.
    write_fd: RawFd,
    max_unpacked: u64,
}

impl Drop for Pool {
    fn drop(&mut self) {
        // SAFETY: `write_fd` is ours and nothing uses it after the
        // last reference to the pool is gone.
        unsafe { libc::close(self.write_fd) };
    }
}

// A connected pair of sockets, both non-blocking and closed on exec.
// A socket, not a pipe, so that a write after the reader is gone
// fails with EPIPE without raising SIGPIPE.
fn socket_pair() -> Option<(RawFd, RawFd)> {
    let mut fds = [0 as RawFd; 2];
    #[cfg(any(target_os = "linux", target_os = "android"))]
    let kind = libc::SOCK_STREAM | libc::SOCK_NONBLOCK | libc::SOCK_CLOEXEC;
    #[cfg(not(any(target_os = "linux", target_os = "android")))]
    let kind = libc::SOCK_STREAM;
    // SAFETY: `fds` has room for the two descriptors.
    if unsafe { libc::socketpair(libc::AF_UNIX, kind, 0, fds.as_mut_ptr()) }
        != 0
    {
        return None;
    }
    #[cfg(not(any(target_os = "linux", target_os = "android")))]
    for fd in fds {
        // SAFETY: `fd` was just returned by socketpair.
        unsafe {
            libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC);
            let flags = libc::fcntl(fd, libc::F_GETFL);
            libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK);
            #[cfg(target_vendor = "apple")]
            {
                let one: libc::c_int = 1;
                libc::setsockopt(
                    fd,
                    libc::SOL_SOCKET,
                    libc::SO_NOSIGPIPE,
                    std::ptr::addr_of!(one).cast(),
                    std::mem::size_of_val(&one) as libc::socklen_t,
                );
            }
        }
    }
    Some((fds[0], fds[1]))
}

fn run(job: Job, max_unpacked: u64) -> Done {
    let (id, result) = match job {
        Job::Unpack { id, data, target, is_brotli, sub } => (
            id,
            unpack(&data, &target, is_brotli, &sub, max_unpacked)
                .map(|()| Status::Unpacked),
        ),
        Job::UnpackFile { id, file, offset, target, is_brotli, sub } => (
            id,
            unpack_file(&file, offset, &target, is_brotli, &sub, max_unpacked)
                .map(|()| Status::Unpacked),
        ),
        Job::Link { id, store_entry, target, copy } => (
            id,
            link_from_store(&store_entry, &target, copy).map(|placed| {
                match placed {
                    Placed::Link => Status::Linked,
                    Placed::Copy => Status::Copied,
                    Placed::Miss => Status::Missed,
                }
            }),
        ),
    };
    match result {
        Ok(status) => Done { id, status, payload: String::new() },
        Err(Error { code, message }) => Done {
            id,
            status: Status::Failed,
            payload: format!("{code}\n{message}"),
        },
    }
}

fn job_id(job: &Job) -> u32 {
    match job {
        Job::Unpack { id, .. }
        | Job::UnpackFile { id, .. }
        | Job::Link { id, .. } => *id,
    }
}

impl Pool {
    /// Start a pool with `threads` workers. `None` when the socket
    /// pair or a thread could not be created.
    pub fn start(threads: usize) -> Option<Arc<Pool>> {
        let (read_fd, write_fd) = socket_pair()?;
        let pool = Arc::new(Pool {
            queue: Mutex::new(Queue { jobs: VecDeque::new(), closed: false }),
            wake: Condvar::new(),
            done: Mutex::new(Vec::new()),
            read_fd,
            write_fd,
            max_unpacked: max_unpacked_bytes(),
        });
        for i in 0..threads.max(1) {
            let worker = Arc::clone(&pool);
            let spawned = std::thread::Builder::new()
                .name(format!("vlt-place-{i}"))
                .spawn(move || worker.work());
            // Some workers are enough. With none, nothing would ever
            // run a job.
            if spawned.is_err() && i == 0 {
                pool.close();
                // SAFETY: nobody was given the read end yet.
                unsafe { libc::close(read_fd) };
                return None;
            }
        }
        Some(pool)
    }

    pub fn read_fd(&self) -> RawFd {
        self.read_fd
    }

    /// Queue a job. False when the pool is closed.
    pub fn submit(&self, job: Job) -> bool {
        let mut queue = self.queue.lock().unwrap_or_else(|e| e.into_inner());
        if queue.closed {
            return false;
        }
        queue.jobs.push_back(job);
        drop(queue);
        self.wake.notify_one();
        true
    }

    /// Stop the workers. A job that is running finishes; queued jobs
    /// are dropped, and nothing more is reported.
    pub fn close(&self) {
        let mut queue = self.queue.lock().unwrap_or_else(|e| e.into_inner());
        queue.closed = true;
        queue.jobs.clear();
        drop(queue);
        self.wake.notify_all();
    }

    fn is_closed(&self) -> bool {
        self.queue.lock().unwrap_or_else(|e| e.into_inner()).closed
    }

    fn next(&self) -> Option<Job> {
        let mut queue = self.queue.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if queue.closed {
                return None;
            }
            if let Some(job) = queue.jobs.pop_front() {
                return Some(job);
            }
            queue = self.wake.wait(queue).unwrap_or_else(|e| e.into_inner());
        }
    }

    fn work(&self) {
        while let Some(job) = self.next() {
            let id = job_id(&job);
            let max = self.max_unpacked;
            // A panic in a job must not take the whole process down.
            let done = catch_unwind(AssertUnwindSafe(|| run(job, max)))
                .unwrap_or_else(|_| Done {
                    id,
                    status: Status::Failed,
                    payload: "EPANIC\nnative placement panicked".to_string(),
                });
            self.report(done);
        }
    }

    fn report(&self, done: Done) {
        if self.is_closed() {
            return;
        }
        let mut list = self.done.lock().unwrap_or_else(|e| e.into_inner());
        let was_empty = list.is_empty();
        list.push(done);
        drop(list);
        // One byte wakes the event loop, which then drains the whole
        // list. While the list is not empty a byte is already on its
        // way.
        if was_empty {
            let byte = [1u8];
            #[cfg(any(target_os = "linux", target_os = "android"))]
            let flags = libc::MSG_NOSIGNAL;
            #[cfg(not(any(target_os = "linux", target_os = "android")))]
            let flags = 0;
            // SAFETY: `write_fd` is open for as long as the pool is,
            // and `byte` is one readable byte. A failed send means
            // the reader is gone or its buffer is full, and in both
            // cases there is nobody left to wake.
            unsafe {
                libc::send(self.write_fd, byte.as_ptr().cast(), 1, flags);
            }
        }
    }

    /// Move finished jobs into `out` as records: id (u32), status
    /// (u32), payload length (u32), payload. All little-endian. A
    /// record that does not fit stays for the next call. Returns the
    /// bytes written.
    pub fn drain(&self, out: &mut [u8]) -> usize {
        let mut list = self.done.lock().unwrap_or_else(|e| e.into_inner());
        let mut written = 0;
        let mut taken = 0;
        for done in list.iter() {
            let mut payload = done.payload.as_bytes();
            // an error message never needs more than this
            if payload.len() > 4096 {
                let mut cut = 4096;
                while !done.payload.is_char_boundary(cut) {
                    cut -= 1;
                }
                payload = &payload[..cut];
            }
            let size = 12 + payload.len();
            if written + size > out.len() {
                break;
            }
            let record = &mut out[written..written + size];
            record[0..4].copy_from_slice(&done.id.to_le_bytes());
            record[4..8].copy_from_slice(&(done.status as u32).to_le_bytes());
            record[8..12]
                .copy_from_slice(&(payload.len() as u32).to_le_bytes());
            record[12..].copy_from_slice(payload);
            written += size;
            taken += 1;
        }
        list.drain(..taken);
        written
    }
}
