// SQL baselines for the disposable test-http.py fixture only.
package main

import (
	"context"
	"database/sql"
	"errors"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/gin-gonic/gin"
	_ "github.com/go-sql-driver/mysql"
	_ "github.com/lib/pq"
	_ "github.com/mattn/go-sqlite3"
	db "github.com/skelpo/EmperorDB/integrations/gin"
)

type baseline struct{ read, write, remove *sql.Stmt }

func (s baseline) Get(ctx context.Context, key string) ([]byte, bool, error) {
	var value []byte
	err := s.read.QueryRowContext(ctx, key).Scan(&value)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, false, nil
	}
	return value, err == nil, err
}

func (s baseline) Put(ctx context.Context, key string, value []byte) error {
	_, err := s.write.ExecContext(ctx, key, value)
	return err
}

func (s baseline) Delete(ctx context.Context, key string) (bool, error) {
	result, err := s.remove.ExecContext(ctx, key)
	if err != nil {
		return false, err
	}
	n, err := result.RowsAffected()
	return n == 1, err
}

func must(err error) {
	if err != nil {
		log.Fatal(err)
	}
}

func main() {
	if len(os.Args) != 4 {
		log.Fatal("usage: compare FIXTURE_DIRECTORY DRIVER PORT")
	}
	root, driver, port := os.Args[1], os.Args[2], os.Args[3]
	var dsn string
	columns := "k TEXT PRIMARY KEY, v BLOB NOT NULL"
	param := "?"
	put := "INSERT INTO items(k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v"
	switch driver {
	case "mysql":
		dsn = "root@unix(" + filepath.Join(root, "m.sock") + ")/app"
		columns = "k VARBINARY(96) PRIMARY KEY, v MEDIUMBLOB NOT NULL"
		put = "INSERT INTO items(k,v) VALUES (?,?) AS changes ON DUPLICATE KEY UPDATE v=changes.v"
	case "postgres":
		dsn = "host=" + root + " user=postgres dbname=postgres sslmode=disable"
		columns = "k TEXT PRIMARY KEY, v BYTEA NOT NULL"
		param = "$1"
		put = "INSERT INTO items(k,v) VALUES ($1,$2) ON CONFLICT(k) DO UPDATE SET v=excluded.v"
	case "sqlite3":
		dsn = filepath.Join(root, "control.sqlite") + "?_synchronous=FULL&_journal_mode=DELETE"
	default:
		log.Fatal("unknown driver")
	}
	pool, err := sql.Open(driver, dsn)
	must(err)
	defer pool.Close()
	pool.SetMaxOpenConns(4)
	if driver == "sqlite3" {
		pool.SetMaxOpenConns(1)
		_, err = pool.Exec("PRAGMA fullfsync=ON")
		must(err)
	}
	_, err = pool.Exec("CREATE TABLE items (" + columns + ")")
	must(err)
	prepare := func(sql string) *sql.Stmt {
		stmt, err := pool.Prepare(sql)
		must(err)
		return stmt
	}
	store := baseline{prepare("SELECT v FROM items WHERE k=" + param), prepare(put), prepare("DELETE FROM items WHERE k=" + param)}
	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	db.Mount(r, "/items", store)
	s := &http.Server{Addr: "127.0.0.1:" + port, Handler: r, ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second}
	must(s.ListenAndServe())
}
