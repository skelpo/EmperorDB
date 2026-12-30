# The app

A trimmed CMS over HTTP, to compare databases by a whole app instead of single operations. The routes, checks and JSON are the same for every database; each has one file for its data layer (`db-emperor.ts`, `db-sqlite.ts`, and `db-sql.ts` for MySQL and Postgres).

- `emperor.ts`, `sqlite.ts`, `mysql.ts`, `mysql2.ts`, `postgres.ts`, `pg.ts`: `load <where> <groups> <revisions>` fills a new database, `serve <where> <port>` is the app.
- `json.ts` writes the answers to reads straight from the pages as bytes, without objects or strings in between; `answers.ts` is its side towards the app. With the app's cache on, and for the other databases, `app.ts` makes them from objects. Both ways must give the same bytes.
- `../rust-app`: the same app in Rust (hyper, one thread for requests and one for syncs), for comparison only. It opens a database that `emperor.ts` has filled.
- `lean/`: the same app with an HTTP server of its own in native TypeScript, made like the one in Rust: one thread with the system's sockets (kqueue or epoll), a function call per request, no streams, events or promises. It is there to compare the languages with the same work; `emperor.ts` shows what an ordinary app over `node:http` gets. It is a benchmark, not a server for the internet. It needs Perry.
  - `http-parse.test.ts`: random and broken requests against the parser of Node.js; runs in Node. `http.test.ts <port>`: a running server over raw sockets. `plants.mjs`: puts mistakes into the server.
  - `same.sh`: compiles it and compares its answers with those of the app over `node:http` and of the one in Rust.
- `edges.ts`: writes the answers into buffers of every size; no byte behind them may change. Only means something compiled by Perry.
- `same.sh`: the app on EmperorDB, on SQLite and in Rust must give the same answers.
- `compare.ts`: the same requests to several servers, whose answers must have the same bytes.
- `bench.sh`: the whole measurement, for all databases in turns. `requests.ts` writes the requests to a file, and `load.c` sends them.
- `load.ts`: a load program for Node.js alone, with times for each kind of request. It is too slow to measure the fastest servers.
- `plants.mjs`: puts mistakes into the EmperorDB layer and the writer of answers, one at a time; `compare.ts` must notice each.
- `servers.sh`: starts and stops a MySQL or Postgres of its own for the app.
- `kill.ts`: kills the server in the middle of saves; every save that was answered must be there afterwards.

A confirmed save is on the disk in every variant (`F_FULLFSYNC` on macOS). Bun needs an ordinary SQLite there (`SQLITE=`), because the commit of the one it takes by itself does not wait for the disk. MySQL uses `fsync` on macOS, which does not either: `fullsync.c` changes that for a copy of it.
