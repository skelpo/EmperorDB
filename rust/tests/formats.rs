//! The formats against the files of golden.py.
use twin::{bytes::*, engine::new_engine, journal::*, page::*, record::*};

fn golden(name: &str) -> Vec<u8> { std::fs::read(format!("{}/../test/golden/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap() }
fn same(a: &[u8], name: &str) {
    let b = golden(name);
    assert_eq!(a.len(), b.len(), "{name}");
    if let Some(i) = (0..a.len()).find(|&i| a[i] != b[i]) { panic!("{name}: first difference at byte {i}") }
}
fn big() -> Vec<u8> { (0..4096u32).map(|i| (i * 7) as u8).collect() }
fn long() -> Vec<u8> { (0..1024u32).map(|i| i as u8).collect() }
fn pages() -> Vec<u8> {
    let mut m = vec![0u8; 4 * PAGE as usize];
    let b = m.as_mut_ptr();
    unsafe {
        write_meta(b, 0, 12, 5, 4, 3);
        set_tree(b, 0, 0, 2, 2, 4);
        set_tree(b, 0, 7, 1, 1, (1 << 40) + 1);
        set_tree(b, 0, 999, 0xfffffffe, 3, 5);
        for (kind, page) in [0, 77, 0xfffffffe].into_iter().enumerate() { set_with_room(b, 0, kind as u32, page) }
        init_page(b, PAGE, 1, LEAF);
        w64(b, PAGE + 8, 9);
        let rows: [(&[u8], &[u8]); 4] = [(b"a", b""), (b"ab", b"value"), (b"b\0c", &big()), (&long(), b"x")];
        for (i, (k, v)) in rows.iter().enumerate() { add_cell(b, PAGE, i as u32, k.as_ptr(), 0, k.len() as u32, v.as_ptr(), 0, v.len() as u32) }
        init_page(b, 2 * PAGE, 2, INNER);
        w64(b, 2 * PAGE + 8, 0x0102030405060708);
        add_cell(b, 2 * PAGE, 0, b"".as_ptr(), 0, 0, 1u32.to_le_bytes().as_ptr(), 0, 4);
        add_cell(b, 2 * PAGE, 1, b"m".as_ptr(), 0, 1, 0xfffffffeu32.to_le_bytes().as_ptr(), 0, 4);
        init_page(b, 3 * PAGE, 3, FREE);
        w64(b, 3 * PAGE + 8, 12);
        w32(b, 3 * PAGE + 24, 77);
        for p in 0..4 { seal_page(b, p * PAGE); assert!(page_is_whole(b, p * PAGE, p)) }
        assert!(meta_is_whole(b, 0) && !meta_is_whole(b, PAGE));
    }
    m
}
#[test]
fn pages_are_golden() { same(&pages(), "pages") }
#[test]
fn a_long_value_is_golden() {
    let v: Vec<u8> = (0..20000u32).map(|i| (i * 11) as u8).collect();
    let mut m = vec![0u8; 3 * PAGE as usize];
    unsafe {
        let mut e = new_engine(40);
        e.seq = 9;
        assert_eq!(twin::tree::insert(&mut e, 0, b"long".as_ptr(), 4, v.as_ptr(), 20000), 0);
        assert_eq!(e.pages, 4);
        for p in 1..4 {
            let g = *e.table.add(p as usize) * PAGE;
            seal_page(e.mem, g);
            copy(m.as_mut_ptr(), (p - 1) * PAGE, e.mem, g, PAGE);
        }
        let c = twin::tree::find(&mut e, 0, b"long".as_ptr(), 4);
        let mut out = vec![0u8; 20000];
        assert!(twin::long::value_size(e.mem, c) == 20000 && twin::long::read_value(&mut e, c, out.as_mut_ptr()) && out == v);
    }
    same(&m, "pages-long");
}
#[test]
fn log_is_golden() {
    let mut m = vec![0u8; 4 * BLOCK as usize];
    let b = m.as_mut_ptr();
    unsafe {
        let seed = generation_seed(5);
        write_log_header(b, 5, 13);
        let second = write_record(b, BLOCK, seed, FIRST_OF_GROUP, 13, 1700000000000001, 0, PUT, b"k".as_ptr(), 1, b"v".as_ptr(), 1);
        let next = write_record(b, second, seed, 0, 14, 0, 0, DELETE, b"gone".as_ptr(), 4, b"".as_ptr(), 0);
        let next = pad_group(b, next);
        let end = write_record(b, next, seed, FIRST_OF_GROUP, 15, (1 << 63) + 5, 0, PUT, long().as_ptr(), 1024, big().as_ptr(), 4096);
        assert_eq!(pad_group(b, end), 4 * BLOCK);
        assert!(log_header_is_whole(b));
        assert_eq!(record_end(b, BLOCK, 4 * BLOCK, seed), second);
        let mut many = vec![0u8; 3 * BLOCK as usize];
        let m = many.as_mut_ptr();
        write_log_header(m, 5, 13);
        let mut c = add_change(m, BLOCK + RECORD_HEADER, 0, PUT, b"k".as_ptr(), 1, b"v".as_ptr(), 1);
        c = add_change(m, c, 3, DELETE, b"gone".as_ptr(), 4, b"".as_ptr(), 0);
        c = add_change(m, c, 999, PUT, long().as_ptr(), 1024, big().as_ptr(), 4096);
        finish_record(m, BLOCK, c, seed, FIRST_OF_GROUP, 13, 77);
        let last = write_record(m, c, seed, 0, 14, 0, 0, PUT, b"z".as_ptr(), 1, b"".as_ptr(), 0);
        pad_group(m, last);
        assert!(many == golden("log-many"), "log-many");
        assert_eq!(record_end(many.as_ptr(), BLOCK, 3 * BLOCK, seed), c);
        assert_eq!(record_end(b, next, end, seed), end);
        assert_eq!(record_end(b, next, end - 1, seed), 0);
        assert_eq!(record_end(b, next, end, generation_seed(3)), 0);
    }
    same(&m, "log")
}
#[test]
fn journal_is_golden() {
    let p = pages();
    let mut m = vec![0u8; 4 * PAGE as usize];
    unsafe {
        init_journal(m.as_mut_ptr(), 3, 12);
        for (i, n) in [0u32, 1, 3].into_iter().enumerate() {
            set_entry(m.as_mut_ptr(), i as u32, n, page_crc(p.as_ptr(), n * PAGE));
            copy(m.as_mut_ptr(), (i as u32 + 1) * PAGE, p.as_ptr(), n * PAGE, PAGE);
        }
        seal_journal(m.as_mut_ptr(), 3);
        assert!(journal_header_is_whole(m.as_ptr(), 3) && entry_page(m.as_ptr(), 2) == 3);
        same(&m, "journal");
        let mut w = vec![0u8; 2 * PAGE as usize];
        init_journal(w.as_mut_ptr(), 2045, 3);
        for i in 0..2045 { set_entry(w.as_mut_ptr(), i, i, i * 3) }
        seal_journal(w.as_mut_ptr(), 2045);
        same(&w, "journal-header");
    }
}
