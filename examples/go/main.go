// CGO_LDFLAGS="-L<folder of the library> -Wl,-rpath,<the same>" go run main.go <folder for the database>
package main

// #cgo CFLAGS: -I${SRCDIR}/../../include
// #cgo LDFLAGS: -lemperordb
// #include <emperordb.h>
import "C"

import (
	"fmt"
	"os"
	"unsafe"
)

// The fields in the order of the description
const (
	id = iota
	slug
	title
	views
	note
)

func must(status C.int32_t) {
	if status != C.EMPEROR_OK {
		panic(fmt.Sprintf("EmperorDB: status %d", status))
	}
}

// The bytes of a string and their number, for the length of one call
func b(s string) (unsafe.Pointer, C.uint32_t) {
	return unsafe.Pointer(unsafe.StringData(s)), C.uint32_t(len(s))
}
func set(row *C.emperor_row, field C.uint32_t, s string) {
	p, n := b(s)
	must(C.emperor_set_text(row, field, p, n))
}
func text(row *C.emperor_row, field C.uint32_t) (string, bool) {
	n := C.emperor_get_text(row, field, nil, 0)
	if n < 1 {
		return "", n == 0
	}
	out := make([]byte, n)
	C.emperor_get_text(row, field, unsafe.Pointer(&out[0]), C.uint32_t(n))
	return string(out), true
}

func main() {
	folder, length := b(os.Args[1])
	db := C.emperor_open(folder, length, 0, C.EMPEROR_CREATE)
	must(C.emperor_status(db))

	// Keys and values
	name, n := b("settings")
	settings := C.emperor_bucket(db, name, n)
	key, kn := b("theme")
	value, vn := b("dark")
	must(C.emperor_put(db, settings, key, kn, value, vn))
	theme := make([]byte, 32)
	size := C.emperor_get(db, settings, key, kn, unsafe.Pointer(&theme[0]), 32)
	fmt.Printf("theme: %s\n", theme[:size])

	// A table
	name, n = b("posts")
	description, dn := b("id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc")
	posts := C.emperor_table_open(db, name, n, description, dn)
	must(C.emperor_table_status(posts))
	row := C.emperor_row_new(posts)

	// Three rows as one change
	must(C.emperor_begin(db))
	for _, p := range []struct {
		slug, title string
		views       C.int32_t
	}{{"hello", "Hello", 0}, {"second", "Second post", 0}, {"third", "Third post", 7}} {
		C.emperor_row_clear(row)
		set(row, slug, p.slug)
		set(row, title, p.title)
		must(C.emperor_set_i32(row, views, p.views))
		must(C.emperor_insert(row))
	}
	must(C.emperor_end(db))
	must(C.emperor_commit(db))

	C.emperor_row_clear(row)
	set(row, slug, "hello")
	set(row, title, "Another")
	if C.emperor_insert(row) == C.EMPEROR_EXISTS {
		fmt.Println("the slug hello is taken")
	}

	// By id, then by a unique index
	must(C.emperor_read(row, 2))
	t, _ := text(row, title)
	remark, there := text(row, note)
	if !there {
		remark = "no note"
	}
	fmt.Printf("2 %s, %d views, %s\n", t, C.emperor_get_i32(row, views), remark)
	index, in := b("slug")
	bySlug := C.emperor_query_new(posts, index, in)
	value, vn = b("hello")
	must(C.emperor_where_text(bySlug, value, vn))
	must(C.emperor_query_next(bySlug, row))
	set(row, title, "Hello again")
	must(C.emperor_set_i32(row, views, 10))
	set(row, note, "pinned")
	must(C.emperor_update(row))
	must(C.emperor_read(row, C.emperor_row_id(row)))
	remark, _ = text(row, note)
	fmt.Printf("hello: %d views, note: %s\n", C.emperor_get_i32(row, views), remark)
	C.emperor_query_free(bySlug)

	// In the order of an index
	index, in = b("views desc")
	top := C.emperor_query_new(posts, index, in)
	for i := 1; C.emperor_query_next(top, row) == C.EMPEROR_OK; i++ {
		t, _ = text(row, title)
		fmt.Printf("%d. %s (%d)\n", i, t, C.emperor_get_i32(row, views))
	}
	C.emperor_query_free(top)

	must(C.emperor_delete_row(posts, 2))
	fmt.Printf("%d posts left\n", C.emperor_table_rows(posts))

	C.emperor_row_free(row)
	C.emperor_table_close(posts)
	must(C.emperor_close(db))
}
