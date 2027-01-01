// Package emperordb embeds EmperorDB. A DB and its children belong to one
// goroutine at a time. Serialize entire transactions when sharing a DB.
package emperordb

/*
#cgo LDFLAGS: -lemperordb
#include <emperordb.h>
*/
import "C"
import (
	"errors"
	"fmt"
	"strings"
	"unsafe"
)

type Error int32

func (e Error) Error() string { return fmt.Sprintf("EmperorDB status %d", e) }

const (
	NotFound Error = 1
	Invalid  Error = 2
	Exists   Error = 7
)

var ErrClosed = errors.New("EmperorDB is closed")

func check(code C.int32_t) error {
	if code != 0 {
		return Error(code)
	}
	return nil
}
func found(code C.int32_t) (bool, error) {
	if code == 1 {
		return false, nil
	}
	return code == 0, check(code)
}
func ptr(s string) unsafe.Pointer  { return unsafe.Pointer(unsafe.StringData(s)) }
func size(s string) C.uint32_t     { return C.uint32_t(len(s)) }
func data(v []byte) unsafe.Pointer { return unsafe.Pointer(unsafe.SliceData(v)) }

// DB is shared by reference. Copies of the wrapper share the same close state.
type DB struct{ *state }
type state struct {
	h      *C.emperor_db
	tables []*C.emperor_table
	active bool
}
type Options struct {
	ReadOnly bool
	MemoryMB uint32
}

func Open(folder string) (*DB, error) { return OpenWith(folder, Options{}) }
func OpenWith(folder string, opts Options) (*DB, error) {
	if folder == "" || strings.ContainsRune(folder, 0) {
		return nil, Invalid
	}
	mode := 1
	if opts.ReadOnly {
		mode = 2
	}
	h := C.emperor_open(ptr(folder), size(folder), C.uint32_t(opts.MemoryMB), C.uint32_t(mode))
	if err := check(C.emperor_status(h)); err != nil {
		C.emperor_close(h)
		return nil, err
	}
	return &DB{&state{h: h}}, nil
}
func (db *DB) Close() error {
	if db.h == nil {
		return nil
	}
	if db.active {
		return Invalid
	}
	for _, t := range db.tables {
		C.emperor_table_close(t)
	}
	code := C.emperor_close(db.h)
	db.h = nil
	db.tables = nil
	return check(code)
}
func (db *DB) Commit() error {
	if db.h == nil {
		return ErrClosed
	}
	return check(C.emperor_commit(db.h))
}
func (db *DB) Checkpoint() error {
	if db.h == nil {
		return ErrClosed
	}
	return check(C.emperor_checkpoint(db.h))
}
func (db *DB) Backup(path string) error {
	if db.h == nil {
		return ErrClosed
	}
	return check(C.emperor_backup(db.h, ptr(path), size(path)))
}
func saving(code C.int32_t) (bool, error) {
	if code == 11 {
		return false, nil
	}
	return code == 0, check(code)
}
func (db *DB) SaveStart() (bool, error) {
	if db.h == nil {
		return false, ErrClosed
	}
	return saving(C.emperor_save_start(db.h))
}
func (db *DB) SaveDone() (bool, error) {
	if db.h == nil {
		return false, ErrClosed
	}
	return saving(C.emperor_save_done(db.h))
}

// Transaction rolls back on error or panic. Commit separately for durability.
func (db *DB) Transaction(fn func() error) error {
	if db.h == nil {
		return ErrClosed
	}
	if err := check(C.emperor_begin(db.h)); err != nil {
		return err
	}
	db.active = true
	defer func() {
		if db.active {
			C.emperor_undo(db.h)
			db.active = false
		}
	}()
	err := fn()
	db.active = false
	if err != nil {
		return errors.Join(err, check(C.emperor_undo(db.h)))
	}
	return check(C.emperor_end(db.h))
}

type Bucket struct {
	db *state
	id C.uint32_t
}

func (db *DB) Bucket(name string) (*Bucket, error) {
	if db.h == nil {
		return nil, ErrClosed
	}
	id := C.emperor_bucket(db.h, ptr(name), size(name))
	if id == 0 {
		if err := check(C.emperor_status(db.h)); err != nil {
			return nil, err
		}
		return nil, Invalid
	}
	return &Bucket{db.state, id}, nil
}

func (b *Bucket) Put(key, value string) error { return b.PutBytes(key, []byte(value)) }
func (b *Bucket) PutBytes(key string, v []byte) error {
	if b.db.h == nil {
		return ErrClosed
	}
	if len(key) > 1024 || len(v) > 16<<20 {
		return Invalid
	}
	return check(C.emperor_put(b.db.h, b.id, ptr(key), size(key), data(v), C.uint32_t(len(v))))
}
func read(fn func(unsafe.Pointer, C.uint32_t) C.int32_t) ([]byte, error) {
	n := fn(nil, 0)
	if n == -1 {
		return nil, nil
	}
	if n < 0 {
		return nil, Invalid
	}
	buf := make([]byte, n)
	if n > 0 && fn(data(buf), C.uint32_t(n)) != n {
		return nil, Invalid
	}
	return buf, nil
}

// Get returns nil for a missing key and a non-nil slice for an empty value.
func (b *Bucket) Get(key string) ([]byte, error) {
	if b.db.h == nil {
		return nil, ErrClosed
	}
	return read(func(p unsafe.Pointer, n C.uint32_t) C.int32_t {
		return C.emperor_get(b.db.h, b.id, ptr(key), size(key), p, n)
	})
}
func (b *Bucket) Delete(key string) (bool, error) {
	if b.db.h == nil {
		return false, ErrClosed
	}
	return found(C.emperor_delete(b.db.h, b.id, ptr(key), size(key)))
}

type Fields map[string]any
type Table struct {
	db    *state
	t     *C.emperor_table
	kinds map[string]string
}

func (db *DB) Table(name, schema string) (*Table, error) {
	if db.h == nil {
		return nil, ErrClosed
	}
	t := C.emperor_table_open(db.h, ptr(name), size(name), ptr(schema), size(schema))
	if err := check(C.emperor_table_status(t)); err != nil {
		C.emperor_table_close(t)
		return nil, err
	}
	kinds := map[string]string{}
	quoted, start := false, 0
	for i, ch := range schema + ";" {
		if ch == '\'' {
			quoted = !quoted
		}
		if quoted || ch != ',' && ch != ';' {
			continue
		}
		parts := strings.Fields(strings.ReplaceAll(schema[start:i], "=", " "))
		if len(parts) < 2 {
			C.emperor_table_close(t)
			return nil, Invalid
		}
		kinds[parts[0]] = parts[1]
		start = i + 1
		if ch == ';' {
			break
		}
	}
	db.tables = append(db.tables, t)
	return &Table{db.state, t, kinds}, nil
}
func (t *Table) field(name string) C.int32_t { return C.emperor_field(t.t, ptr(name), size(name)) }
func (t *Table) write(id *int64, values Fields) (int64, error) {
	if t.db.h == nil {
		return 0, ErrClosed
	}
	r := C.emperor_row_new(t.t)
	defer C.emperor_row_free(r)
	if id != nil {
		if err := check(C.emperor_set_i64(r, 0, C.int64_t(*id))); err != nil {
			return 0, err
		}
	}
	for name, value := range values {
		i := t.field(name)
		if i < 0 || id != nil && i == 0 {
			return 0, Invalid
		}
		f := C.uint32_t(i)
		var code C.int32_t
		switch v := value.(type) {
		case nil:
			code = C.emperor_set_null(r, f)
		case bool:
			code = C.emperor_set_bool(r, f, C.bool(v))
		case int:
			if t.kinds[name] == "i64" {
				code = C.emperor_set_i64(r, f, C.int64_t(v))
			} else if int(int32(v)) == v {
				code = C.emperor_set_i32(r, f, C.int32_t(v))
			} else {
				return 0, Invalid
			}
		case int32:
			code = C.emperor_set_i32(r, f, C.int32_t(v))
		case int64:
			code = C.emperor_set_i64(r, f, C.int64_t(v))
		case string:
			code = C.emperor_set_text(r, f, ptr(v), size(v))
		case []byte:
			code = C.emperor_set_text(r, f, data(v), C.uint32_t(len(v)))
		default:
			return 0, Invalid
		}
		if err := check(code); err != nil {
			return 0, err
		}
	}
	if id != nil {
		return *id, check(C.emperor_update(r))
	}
	if err := check(C.emperor_insert(r)); err != nil {
		return 0, err
	}
	return int64(C.emperor_row_id(r)), nil
}
func (t *Table) Insert(values Fields) (int64, error)  { return t.write(nil, values) }
func (t *Table) Update(id int64, values Fields) error { _, err := t.write(&id, values); return err }
func (t *Table) Delete(id int64) (bool, error) {
	if t.db.h == nil {
		return false, ErrClosed
	}
	return found(C.emperor_delete_row(t.t, C.int64_t(id)))
}
func (t *Table) snapshot(r *C.emperor_row) (Fields, error) {
	out := Fields{}
	for name, kind := range t.kinds {
		f := C.uint32_t(t.field(name))
		if C.emperor_is_null(r, f) {
			out[name] = nil
			continue
		}
		switch kind {
		case "i64":
			out[name] = int64(C.emperor_get_i64(r, f))
		case "i32":
			out[name] = int32(C.emperor_get_i32(r, f))
		case "bool":
			out[name] = bool(C.emperor_get_bool(r, f))
		default:
			v, err := read(func(p unsafe.Pointer, n C.uint32_t) C.int32_t { return C.emperor_get_text(r, f, p, n) })
			if err != nil {
				return nil, err
			}
			if kind == "text" {
				out[name] = string(v)
			} else {
				out[name] = v
			}
		}
	}
	return out, nil
}
func (t *Table) Get(id int64) (Fields, error) {
	if t.db.h == nil {
		return nil, ErrClosed
	}
	r := C.emperor_row_new(t.t)
	defer C.emperor_row_free(r)
	if ok, err := found(C.emperor_read(r, C.int64_t(id))); !ok {
		return nil, err
	}
	return t.snapshot(r)
}

// Find walks an index, optionally matching a prefix of its columns.
func (t *Table) Find(index string, eq ...any) ([]Fields, error) {
	if t.db.h == nil {
		return nil, ErrClosed
	}
	q := C.emperor_query_new(t.t, ptr(index), size(index))
	defer C.emperor_query_free(q)
	for _, value := range eq {
		var code C.int32_t
		switch v := value.(type) {
		case nil:
			code = C.emperor_where_null(q)
		case string:
			code = C.emperor_where_text(q, ptr(v), size(v))
		case []byte:
			code = C.emperor_where_text(q, data(v), C.uint32_t(len(v)))
		case int:
			if int(int32(v)) != v {
				return nil, Invalid
			}
			code = C.emperor_where_i32(q, C.int32_t(v))
		case int32:
			code = C.emperor_where_i32(q, C.int32_t(v))
		case int64:
			code = C.emperor_where_i64(q, C.int64_t(v))
		case bool:
			code = C.emperor_where_bool(q, C.bool(v))
		default:
			return nil, Invalid
		}
		if err := check(code); err != nil {
			return nil, err
		}
	}
	r := C.emperor_row_new(t.t)
	defer C.emperor_row_free(r)
	var rows []Fields
	for {
		if ok, err := found(C.emperor_query_next(q, r)); !ok {
			return rows, err
		}
		values, err := t.snapshot(r)
		if err != nil {
			return nil, err
		}
		rows = append(rows, values)
	}
}

// BuildIndexes finishes pending indexes before querying a migrated table.
func (t *Table) BuildIndexes() error {
	if t.db.h == nil {
		return ErrClosed
	}
	for {
		code := C.emperor_table_tidy(t.t, 1000)
		if code != C.EMPEROR_MORE {
			return check(code)
		}
	}
}

func (t *Table) Sum(field string) (int64, error) {
	if t.db.h == nil {
		return 0, ErrClosed
	}
	f := t.field(field)
	if f < 0 {
		return 0, Invalid
	}
	q := C.emperor_query_new(t.t, nil, 0)
	defer C.emperor_query_free(q)
	if err := check(C.emperor_group_by(q, nil, 0, 1)); err != nil {
		return 0, err
	}
	i := C.emperor_group_total(q, C.uint32_t(f))
	if i < 0 {
		return 0, Invalid
	}
	r := C.emperor_row_new(t.t)
	defer C.emperor_row_free(r)
	if ok, err := found(C.emperor_query_next(q, r)); !ok {
		return 0, err
	}
	return int64(C.emperor_group_value(q, C.uint32_t(i), 0)), nil
}
