# EmperorDB for Gin

This Go module provides a native bucket client, Gin middleware and routes. Use the standalone EmperorDB 0.3.0 server. From a separate Go module add a local replacement for this source tree.

    go mod edit -replace github.com/skelpo/EmperorDB/integrations/gin=/absolute/path/to/integrations/gin
    go get github.com/skelpo/EmperorDB/integrations/gin@v0.0.0

```go
import (
    "github.com/gin-gonic/gin"
    db "github.com/skelpo/EmperorDB/integrations/gin"
)

func mount(r *gin.Engine, bucket *db.Bucket) {
    db.Mount(r, "/items", bucket)
    private := r.Group("/notes", db.With(bucket))
    private.GET("/:key", func(c *gin.Context) {
        data, found, err := db.From(c).Get(c.Request.Context(), c.Param("key"))
        switch {
        case err != nil: c.Status(503)
        case !found: c.Status(404)
        default: c.Data(200, "application/octet-stream", data)
        }
    })
}
```

Create the shared bucket once with `bucket, err := db.New("/srv/data", "notes", 4)`. Handle the error and call `bucket.Close()` after the app drains active requests. The client acquires a socket per operation from a bounded pool. A request deadline can shorten the five-second maximum wait. Failed sockets are discarded. An interrupted write may have committed.

Run `go test ./...` or `go run ./cmd/demo /srv/data notes 8082`. The nested `compare` module contains the optional SQL benchmark dependencies. See [shared behavior and tests](../HTTP.md). The routes need app-level authorization before public use.

## Embedded mode

Build with cgo and the `embedded` tag to use `OpenEmbedded(directory, name)`. The result implements the same `Store` interface used by `Mount`. Call `Close()` after draining requests. See the [build and test instructions](../HTTP.md#embedded-builds).
