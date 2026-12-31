# EmperorDB for Blood HTTP

Use Blood 0.0.28 with the official `http` package and the standalone EmperorDB 0.3.0 server. This package implements the client in Blood with `std.sys.Unix` and `std.sys.Net`. Its `emperor.Routes` layer implements `http.App`.

    blood check
    blood lint
    blood test
    blood build emperor.main --opt 3 -o /tmp/emperor-demo
    /tmp/emperor-demo /srv/data notes 8083

The reusable client lives in `bucket.blood`. The main program in `app.blood` shows how to provide the HTTP layer. In a workspace, use `emperor` as a package dependency. The client can also be used from your own handlers.

```blood
namespace example

pub fn save(directory: str, key: str, value: [u8]) needs { std.sys.Unix, std.sys.Net } fails { std.sys.IoError, emperor.Error } {
    let bucket = emperor.Bucket.new(directory, "notes")
    defer emperor.Bucket.close(move bucket)
    bucket.put(key, value)?
}
```

`bucket.get(key)?` returns an optional vector of bytes. `bucket.delete(key)?` returns whether the key existed. The HTTP example shares one connection through a mutex. On an error the client closes it and the next call reconnects. The server may have committed an interrupted write. Socket operations are blocking, without a client timeout. A stalled database can stall this handler. Use this prototype on a trusted local machine.

See [shared behavior and tests](../HTTP.md).

## Embedded mode

The embedded build uses the same HTTP handlers with the native `Local` service in `../native/embedded.blood`. The build script supplies the FFI manifest and static libraries in a separate build directory. See the [build and test instructions](../HTTP.md#embedded-builds).
