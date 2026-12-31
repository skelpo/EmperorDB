package emperorgin

import (
	"context"
	"errors"
	"io"
	"net"
	"testing"
)

func TestCloseAndCancellation(t *testing.T) {
	b, err := New(t.TempDir(), "notes", 1)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, _, err := b.Get(ctx, "missing"); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled request: %v", err)
	}
	if err := b.Close(); err != nil {
		t.Fatal(err)
	}
	if err := b.Close(); err != nil {
		t.Fatal(err)
	}
	if err := b.Put(context.Background(), "key", nil); !errors.Is(err, net.ErrClosed) {
		t.Fatalf("closed bucket: %v", err)
	}
}

func TestRejectMismatchedReply(t *testing.T) {
	client, server := net.Pipe()
	defer client.Close()
	defer server.Close()
	go func() {
		var header [10]byte
		if _, err := io.ReadFull(server, header[:]); err != nil {
			return
		}
		little.PutUint32(header[4:], 2)
		header[8] = 0
		_, _ = server.Write(header[:9])
	}()
	c := connection{Conn: client}
	if _, _, err := c.ask(get, []byte{0}); err == nil {
		t.Fatal("accepted wrong request ID")
	}
}
