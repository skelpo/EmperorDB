package main

// #include <emperordb.h>
import "C"
import "unsafe"

func main() {
	db := C.emperor_open(ptr("data"), 4, 0, C.EMPEROR_CREATE)
	defer C.emperor_close(db)
	must(C.emperor_status(db))
	settings := C.emperor_bucket(db, ptr("settings"), 8)
	must(C.emperor_put(db, settings,
		ptr("cover"), 5, ptr("Night skies"), 11))
	must(C.emperor_commit(db))
}

func ptr(s string) unsafe.Pointer {
	return unsafe.Pointer(unsafe.StringData(s))
}

func must(status C.int32_t) {
	if status != 0 {
		panic(status)
	}
}
