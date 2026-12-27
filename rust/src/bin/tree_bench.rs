//! tree_bench <rows> <reads> <mixed steps>: the same lines as bench/tree.ts.
use std::time::Instant;
use twin::{cursor::*, engine::*, tree::*, work::*};
fn main() {
    let a: Vec<u32> = std::env::args().skip(1).map(|x| x.parse().unwrap()).collect();
    let (n, reads, steps) = (a[0], a[1], a[2]);
    unsafe {
        let mut e = new_engine(4000);
        assert_eq!(new_tree(&mut e), OK);
        assert_eq!(mixed_work(&mut e, steps, 1), OK);
        let d = digest(&mut e);
        println!("mixed {steps} pages {} height {} rows {} digest {}", e.pages, e.height, e.rows, d);
        drop(e);
        let mut e = new_engine(16000);
        assert_eq!(new_tree(&mut e), OK);
        let s = Instant::now();
        assert_eq!(fill_rows(&mut e, n), OK);
        println!("insert {:.1}", s.elapsed().as_nanos() as f64 / n as f64);
        let mut c = new_cursor();
        for r in 0..5 {
            let s = Instant::now();
            assert_eq!(read_rows(&mut e, n, reads, r + 1), reads.wrapping_mul(7));
            println!("get {:.1}", s.elapsed().as_nanos() as f64 / reads as f64);
            let s = Instant::now();
            assert_eq!(scan_rows(&mut e, &mut c), n.wrapping_mul(7));
            println!("scan {:.2}", s.elapsed().as_nanos() as f64 / n as f64);
        }
        let d = digest(&mut e);
        println!("rows {n} pages {} height {} digest {}", e.pages, e.height, d);
    }
}
