//go:build embedded && cgo

package emperorgin

/*
#include <stdint.h>
#include <stddef.h>
typedef struct Store Store;
Store *edb_open(const uint8_t *, size_t, const uint8_t *, size_t);
void edb_close(Store *);
int32_t edb_call(Store *, uint8_t, const uint8_t *, size_t, const uint8_t *, size_t, uint8_t *, size_t);
*/
import "C"

import (
	"context"
	"errors"
	"sync"
	"unsafe"
)

type Embedded struct {
	mu sync.Mutex
	db *C.Store
}

func OpenEmbedded(directory, name string) (*Embedded, error) {
	db := C.edb_open((*C.uint8_t)(unsafe.Pointer(unsafe.StringData(directory))), C.size_t(len(directory)), (*C.uint8_t)(unsafe.Pointer(unsafe.StringData(name))), C.size_t(len(name)))
	if db == nil {
		return nil, errors.New("cannot open embedded bucket")
	}
	return &Embedded{db: db}, nil
}

func (b *Embedded) Close() error {
	b.mu.Lock()
	defer b.mu.Unlock()
	C.edb_close(b.db)
	b.db = nil
	return nil
}

func ptr(x []byte) *C.uint8_t { return (*C.uint8_t)(unsafe.Pointer(unsafe.SliceData(x))) }

func (b *Embedded) call(ctx context.Context, op byte, k string, v []byte) ([]byte, bool, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, false, err
	}
	if len(v) > MaxValue {
		return nil, false, errors.New("value too large")
	}
	var buf []byte
	if op == get {
		buf = make([]byte, 4096)
	}
	for {
		n := int(C.edb_call(b.db, C.uint8_t(op), (*C.uint8_t)(unsafe.Pointer(unsafe.StringData(k))), C.size_t(len(k)), ptr(v), C.size_t(len(v)), ptr(buf), C.size_t(len(buf))))
		if n == -1 {
			return nil, false, nil
		}
		if n < 0 || n > MaxValue {
			return nil, false, errors.New("embedded bucket operation failed")
		}
		if n <= len(buf) {
			return buf[:n], true, nil
		}
		buf = make([]byte, n)
	}
}
func (b *Embedded) Get(ctx context.Context, k string) ([]byte, bool, error) {
	return b.call(ctx, get, k, nil)
}
func (b *Embedded) Put(ctx context.Context, k string, v []byte) error {
	_, _, err := b.call(ctx, put, k, v)
	return err
}
func (b *Embedded) Delete(ctx context.Context, k string) (bool, error) {
	_, ok, err := b.call(ctx, remove, k, nil)
	return ok, err
}
