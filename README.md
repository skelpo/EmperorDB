# EmperorDB

A small storage engine in native TypeScript, compiled by [Perry](https://github.com/PerryTS/perry). Early work: the file format can still change.

- Bytes to bytes, in order of the keys: `put`, `del`, `find`, a cursor for ranges, `commit`, `checkpoint`. Up to 1,000 trees in one database, each with its own keys: a table is one, an index is another, and one transaction can change several. `begin` and `end` make several changes one: after a crash all of them are there or none. `undo` takes them back. Keys up to 1024 bytes, values up to 256 KB; those over 4 KB are outside the tree: in whole pages, and the rest in pieces of pages that they share.
- Tables on top of it (`src/table.ts`): a row, its entries in the indexes and its long texts change as one. Fields are read where they lie, without making objects of a row.
- The database knows its tables (`src/catalog.ts`): `openTable` compares what the program says with what is there. New fields at the end that may be null are there at once, without touching a row; new indexes are built by `tidyTable` in steps between other work, and go on after a crash where they were. Anything else is refused with `OTHER_TABLE`, and nothing changes.
- `Shared` (`src/shared.ts`) lets the requests of a server share syncs, and the server goes on while the disk works. Each request has its `request()`: it uses the engine through `run`, and answers after `saved()`, also if it only reads. That waits only if something the request has seen or changed is not on the disk yet.
- A B+ tree of 16 KB pages, a log with group commit, and checkpoints through a journal. When `commit` returns OK, the changes survive a crash and a power failure.
- A checkpoint goes on in small steps between the changes (`src/checkpoint.ts`), and its syncs run on a thread of their own, so no save has to wait for all of it.
- `openForReading` writes nothing at all: it works on a full disk, and brings what a crash left in order in memory only. Many processes can have a database open like this at once.
- `beginBackup` and `stepBackup` (`src/backup.ts`) copy a database into another folder in small steps while it goes on changing. The copy is the database after one change, and every page is checked on its way.
- One process at a time can change a database: a second open gives `IN_USE`. One thread for everything but the syncs of `Shared`. macOS and Linux.

`FORMATS.md` describes the files. `rust/` and `blood/` have the same engine in Rust and in Blood. They are there to compare speed and files, not to be used.

## The tool

    perry compile tools/emperor.ts -o emperor
    ./emperor check <folder>          # reads everything and says whether it is whole; writes nothing
    ./emperor backup <folder> <to>    # a copy in an empty folder, checked at the end

Both need a database that no program has open for changes. A program that has it open makes a copy itself, with `beginBackup` or with `Shared.backup` between its requests.

## Tests

    (cd vendor/perry-native && npm install && npm run build)
    npm install
    node test/formats.ts                                             # file formats against files made by test/golden.py
    node test/rows.ts                                                # rows and keys
    node test/tree.ts                                                # random changes against a model
    test/sim.sh out/sim && (cd out/sim && node test/crash.ts)        # power failures on a simulated disk
    test/sim.sh out/sim && (cd out/sim && node test/damage.ts)       # damaged files
    test/sim.sh out/sim && (cd out/sim && node test/backup.ts)       # copies of a database that changes meanwhile
    test/sim.sh out/sim && (cd out/sim && node test/transactions.ts) # several changes as one
    test/sim.sh out/sim && (cd out/sim && node test/tables.ts)       # rows with their indexes and long texts
    test/sim.sh out/sim && (cd out/sim && node test/catalog.ts)      # tables whose fields and indexes change
    test/sim.sh out/sim && (cd out/sim && node test/steps.ts 1 6 9)  # checkpoints in steps: the power goes at every ninth call
    test/sim.sh out/sim && (cd out/sim && node test/long-sim.ts d 1 30 3000 100 512)  # long use: nothing may grow
    test/sim.sh out/sim && (cd out/sim && node test/shared.ts)       # requests that share a sync
    test/sim.sh out/sim && (cd out/sim && node test/errors.ts)       # failed reads, a full disk, a second open
    node test/plant.ts                                               # plants mistakes; the tests must catch each

These run in Node. `mini.sh` compiles them with Perry on another Mac, compares the files of both engines, and kills a writing process again and again (`test/kill.ts`).

## The app in `app/`

A trimmed CMS over HTTP, to compare databases by a whole app instead of single operations. The routes, checks and JSON are the same for every database; each has one file for its data layer (`db-emperor.ts`, `db-sqlite.ts`, and `db-sql.ts` for MySQL and Postgres).

- `emperor.ts`, `sqlite.ts`, `mysql.ts`, `mysql2.ts`, `postgres.ts`, `pg.ts`: `load <where> <groups> <revisions>` fills a new database, `serve <where> <port>` is the app.
- `json.ts` writes the answers to reads straight from the pages as bytes, without objects or strings in between; `answers.ts` is its side towards the app. With the app's cache on, and for the other databases, `app.ts` makes them from objects. Both ways must give the same bytes.
- `../rust-app`: the same app in Rust (hyper, one thread for requests and one for syncs), for comparison only. It opens a database that `emperor.ts` has filled.
- `lean/`: the same app with an HTTP server of its own in native TypeScript, made like the one in Rust: one thread with the system's sockets (kqueue or epoll), a function call per request, no streams, events or promises. It is there to compare the languages with the same work; `emperor.ts` shows what an ordinary app over `node:http` gets. It is a benchmark, not a server for the internet. It needs Perry.
  - `http-parse.test.ts`: random and broken requests against the parser of Node.js; runs in Node. `http.test.ts <port>`: a running server over raw sockets. `plants.mjs`: puts mistakes into the server.
  - `mini.sh`: compiles it on another Mac and compares it with the app over `node:http` and the one in Rust.
- `edges.ts`: writes the answers into buffers of every size; no byte behind them may change. Only means something compiled by Perry.
- `compare.ts`: the same requests to several servers, whose answers must have the same bytes.
- `load.ts`: requests per second and times, for reading only, 5 %, 50 % and 100 % saves.
- `plants.mjs`: puts mistakes into the EmperorDB layer and the writer of answers, one at a time; `compare.ts` must notice each.
- `servers.sh`: starts and stops a MySQL or Postgres of its own for the app.
- `kill.ts`: kills the server in the middle of saves; every save that was answered must be there afterwards.

A confirmed save is on the disk in every variant (`F_FULLFSYNC` on macOS). Bun needs an ordinary SQLite there (`SQLITE=`), because the commit of the one it takes by itself does not wait for the disk. MySQL uses `fsync` on macOS, which does not either: `fullsync.c` changes that for a copy of it.

## Licence

MIT, see `LICENSE`.
