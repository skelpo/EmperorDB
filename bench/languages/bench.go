// See bench.c.
package main

// #cgo CFLAGS: -I${SRCDIR}/../../include
// #cgo LDFLAGS: -lemperordb
// #include <emperordb.h>
import "C"

import (
	"fmt"
	"os"
	"strconv"
	"time"
	"unsafe"
)

func must(status C.int32_t) {
	if status != C.EMPEROR_OK {
		panic(fmt.Sprintf("EmperorDB: status %d", status))
	}
}
func b(s string) (unsafe.Pointer, C.uint32_t) {
	return unsafe.Pointer(unsafe.StringData(s)), C.uint32_t(len(s))
}
func set(row *C.emperor_row, field C.uint32_t, s string) {
	p, n := b(s)
	must(C.emperor_set_text(row, field, p, n))
}
func text(row *C.emperor_row, field C.uint32_t) string {
	out := make([]byte, C.emperor_get_text(row, field, nil, 0))
	C.emperor_get_text(row, field, unsafe.Pointer(&out[0]), C.uint32_t(len(out)))
	return string(out)
}

func main() {
	const rows, reads, group = 200000, 300000, 1000
	folder, length := b(os.Args[1])
	db := C.emperor_open(folder, length, 256, C.EMPEROR_CREATE)
	must(C.emperor_status(db))
	name, n := b("posts")
	description, dn := b("id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc")
	posts := C.emperor_table_open(db, name, n, description, dn)
	must(C.emperor_table_status(posts))
	row := C.emperor_row_new(posts)
	sum := 0
	t := time.Now()
	for i := 1; i <= rows; i++ {
		if i%group == 1 {
			must(C.emperor_begin(db))
		}
		C.emperor_row_clear(row)
		set(row, 1, "post-"+strconv.Itoa(i))
		set(row, 2, "The title of post number "+strconv.Itoa(i))
		must(C.emperor_set_i32(row, 3, C.int32_t(i*7919%100003)))
		must(C.emperor_insert(row))
		if i%group == 0 {
			must(C.emperor_end(db))
		}
	}
	must(C.emperor_commit(db))
	insert := time.Since(t).Nanoseconds() / rows
	t = time.Now()
	for i := 0; i < reads; i++ {
		must(C.emperor_read(row, C.int64_t(i*7919%rows+1)))
		sum += len(text(row, 2)) + int(C.emperor_get_i32(row, 3))
	}
	read := time.Since(t).Nanoseconds() / reads
	t = time.Now()
	index, in := b("views desc")
	all := C.emperor_query_new(posts, index, in)
	for C.emperor_query_next(all, row) == C.EMPEROR_OK {
		sum += len(text(row, 2)) + int(C.emperor_get_i32(row, 3))
	}
	scan := time.Since(t).Nanoseconds() / rows
	C.emperor_query_free(all)
	fmt.Printf("insert %d read %d scan %d sum %d\n", insert, read, scan, sum)
	C.emperor_row_free(row)
	C.emperor_table_close(posts)
	must(C.emperor_close(db))
}
