# EmperorDB for Go

Run the commands from the root of an EmperorDB checkout. For native builds download the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and replace `/absolute/path/to/extracted-library` with its unpacked directory. The programs use a fresh working directory and write `settings["cover"] = "Night skies"` to a database named `data`.

## Open an embedded database from a Go service

Use EmperorDB in Go through a cgo module. Read binary values, insert named fields, handle duplicate keys and roll back failed writes.

You need Go 1.20 or later, cgo, a C compiler and the native library.

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
case "$(uname)" in
  Darwin) export EMPERORDB="$LIB/libemperordb.dylib" ;;
  Linux)  export EMPERORDB="$LIB/libemperordb.so" ;;
esac
cd "$(mktemp -d)"
go mod init example.com/cover
go mod edit -replace github.com/skelpo/EmperorDB/sdk/go="$ROOT/sdk/go"
go get github.com/skelpo/EmperorDB/sdk/go@v0.0.0
cp "$ROOT/site/samples/cover.go" .
export CGO_CFLAGS="-I$LIB" CGO_LDFLAGS="-L$LIB"
go build -ldflags="-w -extldflags=-Wl,-rpath,$LIB" -o cover .
./cover
```

```go
package main

import emperor "github.com/skelpo/EmperorDB/sdk/go"

func main() {
	db, err := emperor.Open("data")
	must(err)
	defer db.Close()

	settings, err := db.Bucket("settings")
	must(err)
	must(settings.Put("cover", "Night skies"))
	must(db.Commit())
}

func must(err error) {
	if err != nil {
		panic(err)
	}
}
```

### Keep a transaction on one goroutine

Pass the open DB to a worker that owns it, or serialize access around entire transactions. The cgo calls stay inside the module. Get returns a nil slice for a missing key and a non-nil slice for an empty value. PutBytes accepts binary payloads.

Use Fields for inserts and partial updates. Transaction rolls back if the function returns an error or panics. Use errors.Is with emperordb.Exists to handle a duplicate unique key. The separate Gin integration provides HTTP middleware.

[Record and transaction example](https://github.com/skelpo/EmperorDB/blob/main/sdk/go/cmd/check/main.go) · [Go guide](https://emperordb.dev/languages/go/)

## Saving changes

For a background save, call `SaveStart` after a transaction. If it returns false, check `SaveDone` periodically. True means the current save is complete. Handle errors from both calls. Writes made during a save require another save.

## Operating limits

Use one writer per folder. Serialize operations on the handle and its children. These calls run synchronously. Finish a transaction before calling commit to wait for durable storage. To share the data between processes, close the embedded handle and open the same folder with [the standalone server](https://emperordb.dev/server/).

Run `sdk/test.sh "$LIB" go` from the repository root with Python 3.10+ to verify a write, rollback, indexed read, sum and backup. See [SDK compatibility and tests](../README.md).
