//! Reading a page, as src/file.ts.
use crate::{disk::disk_read, engine::*, page::*};
pub unsafe fn load_page(e: &mut Engine, number: u32, g: u32) -> i32 {
    let got = disk_read(e.pages_file, e.mem, g, PAGE, number as i64 * PAGE as i64);
    if got < 0 { return IO_ERROR }
    if got == PAGE as i32 && page_is_whole(e.mem, g, number) { OK } else { DAMAGED }
}
