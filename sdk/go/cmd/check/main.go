package main

import (
	"errors"
	db "github.com/skelpo/EmperorDB/sdk/go"
)

func must(err error) {
	if err != nil {
		panic(err)
	}
}
func assert(b bool) {
	if !b {
		panic("check failed")
	}
}
func main() {
	d, e := db.Open("data")
	must(e)
	defer d.Close()
	b, e := d.Bucket("settings")
	must(e)
	must(b.Put("cover", "Night skies"))
	must(b.PutBytes("blob", []byte{0, 255}))
	v, e := b.Get("blob")
	must(e)
	assert(string(v) == "\x00\xff")
	t, e := d.Table("posts", "id i64, slug text, views i32 = 0; unique slug")
	must(e)
	must(t.BuildIndexes())
	id, e := t.Insert(db.Fields{"slug": "night", "views": 7})
	must(e)
	must(d.Transaction(func() error { return t.Update(id, db.Fields{"views": 9}) }))
	e = d.Transaction(func() error {
		if err := b.Put("cover", "broken"); err != nil {
			return err
		}
		_, err := t.Insert(db.Fields{"slug": "night"})
		return err
	})
	assert(errors.Is(e, db.Exists))
	rows, e := t.Find("slug", "night")
	must(e)
	assert(len(rows) == 1 && rows[0]["views"] == int32(9))
	sum, e := t.Sum("views")
	must(e)
	assert(sum == 9)
	_, e = d.SaveStart()
	must(e)
	must(d.Commit())
	done, e := d.SaveDone()
	must(e)
	assert(done)
	must(d.Backup("backup"))
	must(d.Close())
	_, e = b.Get("cover")
	assert(errors.Is(e, db.ErrClosed))
}
