//! Many requests that share one sync, as src/shared.ts. The syncs run on a thread of their own.
use std::{cell::RefCell, rc::Rc, time::{Duration, Instant}};
use tokio::sync::{mpsc, oneshot};
use twin::{disk::disk_sync, engine::*, store::*};

pub struct Shared {
    pub e: Option<Box<Engine>>,
    jobs: std::sync::mpsc::Sender<i32>,
    waiting: Vec<oneshot::Sender<i32>>,
    flight: Option<Vec<oneshot::Sender<i32>>>,
    flight_seq: u64,
    started: Instant,
    expected: usize,
    deadline: Instant,
    timer: Option<tokio::task::AbortHandle>,
    planned: bool,
}
pub type Handle = Rc<RefCell<Shared>>;

pub fn share(mut e: Box<Engine>) -> Handle {
    e.shared = true;
    let (jobs, work) = std::sync::mpsc::channel::<i32>();
    let (tell, mut told) = mpsc::unbounded_channel();
    std::thread::spawn(move || while let Ok(fd) = work.recv() { if tell.send(unsafe { disk_sync(fd) }).is_err() { break } });
    let now = Instant::now();
    let s = Rc::new(RefCell::new(Shared { e: Some(e), jobs, waiting: vec![], flight: None, flight_seq: 0, started: now, expected: 0, deadline: now, timer: None, planned: false }));
    let to = s.clone();
    tokio::task::spawn_local(async move { while let Some(ok) = told.recv().await { landed(&to, ok) } });
    s
}
/// Resolves when change `last` and all before it are safe.
pub async fn until(s: &Handle, last: u64) -> i32 {
    let wait = {
        let mut x = s.borrow_mut();
        let Some(e) = &x.e else { return BAD_ARGUMENT };
        if e.durable >= last { return e.status }
        let (done, wait) = oneshot::channel();
        let covered = x.flight_seq >= last;
        match &mut x.flight {
            Some(all) if covered => all.push(done),
            f => {
                let idle = f.is_none();
                x.waiting.push(done);
                if idle { plan(s, &mut x) }
            }
        }
        wait
    };
    wait.await.unwrap_or(IO_ERROR)
}
/// After the requests at hand, and those who were just told get a moment to come back.
fn plan(s: &Handle, x: &mut Shared) {
    if x.planned { return }
    let left = if x.waiting.len() >= x.expected { Duration::ZERO } else { x.deadline.saturating_duration_since(Instant::now()) };
    let to = s.clone();
    if !left.is_zero() {
        if x.timer.is_none() { x.timer = Some(tokio::task::spawn_local(async move { tokio::time::sleep(left).await; begin(&to) }).abort_handle()) }
        return;
    }
    if let Some(t) = x.timer.take() { t.abort() }
    x.planned = true;
    tokio::task::spawn_local(async move { tokio::task::yield_now().await; begin(&to) });
}
fn tell(all: Vec<oneshot::Sender<i32>>, status: i32) { for done in all { let _ = done.send(status); } }
fn begin(s: &Handle) {
    let mut x = s.borrow_mut();
    x.planned = false;
    x.timer = None;
    if x.waiting.is_empty() { return }
    let all = std::mem::take(&mut x.waiting);
    let Some(e) = &mut x.e else { return };
    let status = unsafe { write_group(e) };
    if !e.unsynced { return tell(all, status) }
    let (seq, log) = (e.seq, e.group_log);
    x.flight = Some(all);
    x.flight_seq = seq;
    x.started = Instant::now();
    let _ = x.jobs.send(log);
}
fn landed(s: &Handle, ok: bool) {
    let mut x = s.borrow_mut();
    let seq = x.flight_seq;
    let Some(e) = &mut x.e else { return };
    let (status, now) = (synced(e, seq, ok), Instant::now());
    let all = x.flight.take().unwrap_or_default();
    x.expected = all.len() + x.waiting.len();
    x.deadline = now + (now - x.started) / 4;
    if !x.waiting.is_empty() { plan(s, &mut x) }
    tell(all, status);
}
pub fn close(s: &Handle) -> i32 {
    let mut x = s.borrow_mut();
    let Some(mut e) = x.e.take() else { return BAD_ARGUMENT };
    let status = unsafe { commit(&mut e) };
    tell(x.flight.take().unwrap_or_default(), status);
    tell(std::mem::take(&mut x.waiting), status);
    unsafe { close_store(e) }
}
