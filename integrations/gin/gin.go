package emperorgin

import (
	"context"
	"io"
	"net/http"
	"regexp"

	"github.com/gin-gonic/gin"
)

// Store is the binary key-value interface used by the HTTP routes.
type Store interface {
	Get(context.Context, string) ([]byte, bool, error)
	Put(context.Context, string, []byte) error
	Delete(context.Context, string) (bool, error)
}

var _ Store = (*Bucket)(nil)

const contextKey = "emperordb.bucket"

var validKey = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,96}$`)

// With injects the shared bucket into this router group.
func With(b Store) gin.HandlerFunc {
	return func(c *gin.Context) { c.Set(contextKey, b); c.Next() }
}

func From(c *gin.Context) Store { return c.MustGet(contextKey).(Store) }

// Mount installs GET, PUT and DELETE at prefix/:key. The caller supplies auth.
func Mount(r gin.IRouter, prefix string, b Store) {
	group := r.Group(prefix, With(b))
	for _, method := range []string{"GET", "PUT", "DELETE"} {
		group.Handle(method, "/:key", serve)
	}
}

func serve(c *gin.Context) {
	key := c.Param("key")
	if !validKey.MatchString(key) {
		c.Status(http.StatusBadRequest)
		return
	}
	b, ctx := From(c), c.Request.Context()
	var data []byte
	var err error
	found := true
	switch c.Request.Method {
	case "GET":
		data, found, err = b.Get(ctx, key)
	case "PUT":
		data, err = io.ReadAll(io.LimitReader(c.Request.Body, MaxValue+1))
		if err != nil {
			c.Status(http.StatusBadRequest)
			return
		}
		if len(data) > MaxValue {
			c.Status(http.StatusRequestEntityTooLarge)
			return
		}
		err = b.Put(ctx, key, data)
	case "DELETE":
		found, err = b.Delete(ctx, key)
	}
	switch {
	case err != nil:
		c.Status(http.StatusServiceUnavailable)
	case !found:
		c.Status(http.StatusNotFound)
	case c.Request.Method == "GET":
		c.Data(http.StatusOK, "application/octet-stream", data)
	default:
		c.Status(http.StatusNoContent)
	}
}
