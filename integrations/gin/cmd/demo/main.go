package main

import (
	"log"
	"net/http"
	"os"
	"time"

	"github.com/gin-gonic/gin"
	db "github.com/skelpo/EmperorDB/integrations/gin"
)

type store interface {
	db.Store
	Close() error
}

var openStore = func(dir, name string) (store, error) { return db.New(dir, name, 4) }

func main() {
	if len(os.Args) != 4 {
		log.Fatal("usage: demo DIRECTORY BUCKET PORT")
	}
	b, err := openStore(os.Args[1], os.Args[2])
	if err != nil {
		log.Fatal(err)
	}
	defer b.Close()
	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	db.Mount(r, "/items", b)
	s := &http.Server{Addr: "127.0.0.1:" + os.Args[3], Handler: r, ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second}
	if err := s.ListenAndServe(); err != nil {
		log.Print(err)
	}
}
