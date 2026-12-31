//! store_tool <what> <folder> ...: what bench/store.ts does, in Rust.
use std::time::Instant;
use twin::{cursor::*, engine::*, store::*, work::*};
#[cfg(windows)]
fn cpu() -> f64 {
    extern "system" { fn GetProcessTimes(process: isize, made: *mut u64, ended: *mut u64, kernel: *mut u64, user: *mut u64) -> i32; }
    let mut t = [0u64; 4];
    let [made, ended, kernel, user] = &mut t;
    unsafe { GetProcessTimes(-1, made, ended, kernel, user) }; // -1 is this process
    (t[2] + t[3]) as f64 * 100.0
}
#[cfg(not(windows))]
fn cpu() -> f64 {
    #[repr(C)] struct T { s: i64, n: i64 }
    extern "C" { fn clock_gettime(c: i32, t: *mut T) -> i32; }
    let mut t = T { s: 0, n: 0 };
    unsafe { clock_gettime(if cfg!(target_os = "macos") { 12 } else { 2 }, &mut t) };
    t.s as f64 * 1e9 + t.n as f64
}
fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let (what, folder) = (a[0].as_str(), a[1].as_str());
    let n = |i: usize| a.get(i).map_or(0, |x| x.parse::<u32>().unwrap());
    unsafe {
        match what {
            // mixed <folder> <steps> <seed> <frames> <log blocks>: makes a database, or goes on with one.
            "mixed" => {
                let made = create(folder, n(5) * 4096);
                assert!(made == OK || made == EXISTS, "create {made}");
                let mut e = open_store(folder, n(4));
                assert_eq!(e.status, OK, "open");
                e.waits = true; // each step at the same place as in the other program
                assert_eq!(mixed_store(&mut e, n(2), n(3)), OK);
                let d = digest(&mut e);
                println!("seq {} rows {} {} {} pages {} checkpoints {} digest {d}", e.seq, e.row_count(0), e.row_count(1), e.row_count(2), e.pages, e.checkpoints);
                assert_eq!(close_store(e), OK);
            }
            // fill <folder> <rows> <per group> <frames>
            "fill" => {
                assert_eq!(create(folder, 64 << 20), OK);
                let mut e = open_store(folder, n(4));
                assert_eq!(e.status, OK, "open");
                e.waits = true; // as in the other program, which does so for everything
                let (s, c) = (Instant::now(), cpu());
                assert_eq!(write_rows(&mut e, 0, n(2), n(3)), OK);
                println!("write {:.1} cpu {:.1}", s.elapsed().as_nanos() as f64 / n(2) as f64, (cpu() - c) / n(2) as f64);
                assert_eq!(close_store(e), OK);
            }
            // more <folder> <first row> <rows> <per group> <frames>: adds rows, `write` lines per row.
            "more" => {
                let mut e = open_store(folder, n(5));
                assert_eq!(e.status, OK, "open");
                e.waits = true;
                let (s, c) = (Instant::now(), cpu());
                assert_eq!(write_rows(&mut e, n(2), n(3), n(4)), OK);
                println!("write {:.1} cpu {:.1}", s.elapsed().as_nanos() as f64 / n(3) as f64, (cpu() - c) / n(3) as f64);
                assert_eq!(close_store(e), OK);
            }
            // read <folder> <rows> <reads> <frames>
            "read" => {
                let mut e = open_store(folder, n(4));
                assert_eq!(e.status, OK, "open");
                let mut c = new_cursor();
                assert_eq!(scan_rows(&mut e, &mut c), n(2).wrapping_mul(7));
                read_rows(&mut e, n(2), n(3), 99);
                for r in 0..3 {
                    let s = Instant::now();
                    assert_eq!(read_rows(&mut e, n(2), n(3), r + 1), n(3).wrapping_mul(7));
                    println!("get {:.1}", s.elapsed().as_nanos() as f64 / n(3) as f64);
                    let s = Instant::now();
                    assert_eq!(scan_rows(&mut e, &mut c), n(2).wrapping_mul(7));
                    println!("scan {:.2}", s.elapsed().as_nanos() as f64 / n(2) as f64);
                }
                assert_eq!(close_store(e), OK);
            }
            _ => panic!("mixed, fill, more or read"),
        }
    }
}
