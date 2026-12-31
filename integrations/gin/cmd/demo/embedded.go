//go:build embedded && cgo

package main

import db "github.com/skelpo/EmperorDB/integrations/gin"

func init() {
	openStore = func(dir, name string) (store, error) { return db.OpenEmbedded(dir, name) }
}
