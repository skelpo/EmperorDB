// Package emperorgin exposes native binary EmperorDB buckets over the local server socket.
package emperorgin

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"path/filepath"
	"sync"
	"time"
)

const (
	MaxValue   = 1 << 20
	openBucket = 9
	put        = 10
	remove     = 11
	get        = 12
)

var little = binary.LittleEndian

// Bucket is safe to share across handlers. Each pool slot owns a socket and
// the bucket handle the server assigned to that specific connection.
type Bucket struct {
	path, name string
	idle       chan *connection
	mu         sync.RWMutex
	closed     bool
}

type connection struct {
	net.Conn
	seq, handle uint32
}

// New connects lazily. Close the bucket after draining in-flight HTTP requests.
func New(directory, name string, connections int) (*Bucket, error) {
	if directory == "" || len(name) == 0 || len(name) > 65535 || connections < 1 || connections > 128 {
		return nil, errors.New("invalid EmperorDB bucket configuration")
	}
	b := &Bucket{path: filepath.Join(directory, "socket"), name: name, idle: make(chan *connection, connections)}
	for i := 0; i < connections; i++ {
		b.idle <- nil
	}
	return b, nil
}

func (b *Bucket) Close() error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return nil
	}
	b.closed = true
	close(b.idle)
	var err error
	for c := range b.idle {
		if c != nil {
			err = errors.Join(err, c.Close())
		}
	}
	return err
}

func short(dst []byte, s string) []byte {
	return append(little.AppendUint16(dst, uint16(len(s))), s...)
}

func (c *connection) ask(op byte, data []byte) ([]byte, bool, error) {
	c.seq++
	header := make([]byte, 9)
	little.PutUint32(header, uint32(5+len(data)))
	little.PutUint32(header[4:], c.seq)
	header[8] = op
	frames := net.Buffers{header, data}
	if _, err := frames.WriteTo(c.Conn); err != nil {
		return nil, false, err
	}
	if _, err := io.ReadFull(c, header); err != nil {
		return nil, false, err
	}
	size := little.Uint32(header)
	if size < 5 || size > 1<<24 || little.Uint32(header[4:]) != c.seq {
		return nil, false, errors.New("invalid EmperorDB response header")
	}
	body := make([]byte, size-5)
	if _, err := io.ReadFull(c, body); err != nil {
		return nil, false, err
	}
	switch header[8] {
	case 0:
		return body, true, nil
	case 1:
		if op == get || op == remove {
			return nil, false, nil
		}
	}
	return nil, false, fmt.Errorf("EmperorDB operation %d returned status %d", op, header[8])
}

func (c *connection) open(name string) error {
	var greeting [8]byte
	if _, err := io.ReadFull(c, greeting[:]); err != nil {
		return err
	}
	if string(greeting[:]) != "EMPEROR\x01" {
		return errors.New("unsupported EmperorDB server protocol")
	}
	data, _, err := c.ask(openBucket, short(nil, name))
	if err != nil {
		return err
	}
	if len(data) != 4 {
		return errors.New("invalid EmperorDB bucket number")
	}
	c.handle = little.Uint32(data)
	return nil
}

func (b *Bucket) call(ctx context.Context, op byte, key string, value []byte) ([]byte, bool, error) {
	if len(key) > 65535 || len(value) > MaxValue {
		return nil, false, errors.New("key or value too large")
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	b.mu.RLock()
	defer b.mu.RUnlock()
	if b.closed {
		return nil, false, net.ErrClosed
	}
	var c *connection
	select {
	case c = <-b.idle:
	case <-ctx.Done():
		return nil, false, ctx.Err()
	}
	// A partial request must never be replayed or returned to the pool.
	reusable := false
	defer func() {
		if !reusable && c != nil {
			c.Close()
			c = nil
		}
		b.idle <- c
	}()
	if err := ctx.Err(); err != nil {
		return nil, false, err
	}
	fresh := c == nil
	if fresh {
		conn, err := (&net.Dialer{}).DialContext(ctx, "unix", b.path)
		if err != nil {
			return nil, false, err
		}
		c = &connection{Conn: conn}
	}
	deadline, _ := ctx.Deadline()
	if err := c.SetDeadline(deadline); err != nil {
		return nil, false, err
	}
	if fresh {
		if err := c.open(b.name); err != nil {
			return nil, false, err
		}
	}
	req := short(little.AppendUint32(nil, c.handle), key)
	if op == put {
		req = append(little.AppendUint32(req, uint32(len(value))), value...)
	}
	body, found, err := c.ask(op, req)
	reusable = err == nil
	return body, found, err
}

func (b *Bucket) Get(ctx context.Context, key string) ([]byte, bool, error) {
	return b.call(ctx, get, key, nil)
}

func (b *Bucket) Put(ctx context.Context, key string, value []byte) error {
	_, _, err := b.call(ctx, put, key, value)
	return err
}

func (b *Bucket) Delete(ctx context.Context, key string) (bool, error) {
	_, found, err := b.call(ctx, remove, key, nil)
	return found, err
}
