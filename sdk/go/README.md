# EmperorDB for Go

[SDK status and checks](https://emperordb.dev/status/) · [Native releases](https://github.com/skelpo/EmperorDB/releases)

The npm and Cargo demos work outside a checkout. For Rust, extract the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and substitute its absolute path. For the other native demos, run from the root of a pinned EmperorDB checkout with Python 3 and curl. The installer verifies the release SHA-256 before extraction and sets up a local environment under `out/native`. Run `. ./out/native/env.sh` in each new shell before building or running your app. Keep the extracted library available at runtime for dynamic bindings.

## Open an embedded database from a Go service

Use EmperorDB in Go through a cgo module. Read binary values, insert named fields, handle duplicate keys and roll back failed writes.

You need Go 1.20 or later, cgo, a C compiler and the native library. Use `go mod edit -replace github.com/skelpo/EmperorDB/sdk/go=/path/to/EmperorDB/sdk/go` in your app and add the module as shown below. Keep the cgo flags for your build.

This SDK is experimental and embedded. Run `python3 sdk/install.py && . ./out/native/env.sh` before using it. For offline installation pass `--archive /path/to/release.tar.gz` to the installer.

```sh
export ROOT="$PWD"
python3 sdk/install.py && . ./out/native/env.sh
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
