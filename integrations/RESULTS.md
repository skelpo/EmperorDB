# Framework benchmarks with EmperorDB 0.3.0

Measured on 31 December 2026 on an Apple M1 Max, macOS 27.2.1. Applications and separate database processes shared a busy development machine. These are local results. Small differences can change between runs. Each test compares equivalent operations inside one framework. Frameworks do different work, so compare across a row only.

**Embedded time saved** is 100 × (1 − embedded time / standalone time). Negative numbers mean embedded took longer. The standalone server uses a Unix socket except in the Node HTTP test, which uses TLS. The application opens a different database directory for each embedded run. The timer includes framework overhead. Results are checked after timing. Write measurements include durable commits.

## How the apps use EmperorDB

[Perry](https://github.com/PerryTS/perry) compiles the TypeScript engine into shared and static libraries with the same [C interface](https://github.com/skelpo/EmperorDB/blob/v0.3.0/include/emperordb.h). Every embedded test runs this engine inside the application process. Perry also compiles the [standalone executable](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) from the same engine sources. In that mode the server owns the database directory and can serve multiple app processes.

| Embedded app | How it calls the engine | Data in EmperorDB |
|---|---|---|
| Express, Fastify, Payload | Node.js loads the shared library through the npm package | Native tables |
| Statamic | PHP loads the shared library through FFI | Native tables |
| Axum, Gin, Blood | The app links the static library through a small C wrapper | Key/value buckets |
| Django, WordPress | A SQLite virtual file system links the static library | SQLite pages in a bucket |

The Axum measurements predate the switch to the [Rust SDK](https://github.com/skelpo/EmperorDB/tree/main/sdk/rust). Both versions link the same native library.

The Node.js apps still run in Node.js. The Rust, Go and Blood demos all call the Perry build. SQLite executes SQL for Django and WordPress in both modes.

**Choosing a mode.** Keep the embedded library open when one process owns the data. Use the server to share the database across workers or keep it open between short-lived requests. Only the Node.js adapters here exercised TLS. The other server integrations need a local Unix socket.

These integrations are experimental. The [Node.js plugins](https://github.com/skelpo/EmperorDB/tree/main/integrations) reuse ORM models. The [CMS adapters](CMS.md) cover simple collections. The [HTTP demos](HTTP.md) support binary buckets. The [SQLite storage adapter](sqlite-vfs) supports one writer and databases under 1 GiB. See each integration’s setup instructions before trying it on a fresh database.

## Express and Fastify

Median **elapsed milliseconds per 1,000 HTTP reads** over four rotating rounds, with a separate load generator, 10,000 rows and an indexed slug lookup. Each ORM supplies the schema for both EmperorDB paths. SQL uses the ORM query API. MySQL and PostgreSQL use plain TCP. [All 18 workloads with throughput and p99](servers/results.md).

| Workload | Clients | Standalone TLS | Embedded | MySQL | PostgreSQL | Embedded time saved |
|---|---:|---:|---:|---:|---:|---:|
| Express / TypeORM | 1 | 334.13 | 181.04 | 338.22 | 358.25 | +45.8% |
| Express / TypeORM | 10 | 103.89 | 77.83 | 123.58 | 120.36 | +25.1% |
| Fastify / Sequelize | 1 | 362.08 | 184.09 | 410.89 | 355.18 | +49.2% |
| Fastify / Sequelize | 10 | 122.23 | 68.73 | 157.47 | 186.79 | +43.8% |

At ten clients the standalone server took 15.9% less time than MySQL and 13.7% less than PostgreSQL in Express. In Fastify it saved 22.4% and 34.6% respectively. At one client, Fastify with PostgreSQL finished slightly ahead of the standalone server.

## Statamic and Payload

All remaining cells show **median / p95 milliseconds per operation**. Each CMS used 200 articles, four rounds and 25 samples per round. Each process warms up before timing. The list reads ten entries by descending slug. Statamic 6.45 uses byte ordering for the fixed-width ASCII slugs and the Eloquent driver for SQL. Payload 3.97 uses its official SQL adapters. Edits change the final article and are verified in a fresh process. [Reproduce the CMS tests](CMS.md).

| Workload | Standalone | Embedded | MySQL | PostgreSQL | SQLite | Embedded time saved |
|---|---:|---:|---:|---:|---:|---:|
| Statamic id | 0.220 / 0.629 | 0.207 / 0.535 | 0.571 / 1.470 | 0.828 / 2.978 | 0.445 / 0.693 | +5.9% |
| Statamic uri | 0.312 / 1.036 | 0.324 / 0.713 | 0.750 / 1.766 | 0.821 / 1.324 | 0.486 / 0.814 | -3.7% |
| Statamic list | 1.790 / 3.318 | 1.621 / 2.413 | 4.333 / 6.803 | 3.414 / 5.731 | 2.859 / 4.247 | +9.4% |
| Statamic edit | 5.727 / 7.732 | 5.591 / 6.180 | 9.752 / 13.371 | 7.652 / 18.841 | 16.109 / 22.919 | +2.4% |
| Payload id | 0.094 / 0.290 | 0.043 / 0.352 | — | 0.913 / 4.171 | 0.206 / 0.498 | +53.9% |
| Payload slug | 0.222 / 0.639 | 0.071 / 0.219 | — | 1.167 / 2.752 | 0.283 / 0.842 | +68.2% |
| Payload list | 0.312 / 1.834 | 0.130 / 0.264 | — | 1.070 / 2.985 | 0.461 / 2.739 | +58.2% |
| Payload edit | 5.977 / 11.044 | 5.910 / 9.178 | — | 7.061 / 16.724 | 16.239 / 20.779 | +1.1% |

Embedding made the largest difference for Payload slug lookups, saving 68.2% of the server time. For Statamic, embedding saved 9.4% on the list and took 3.7% longer on the URI lookup. Both CMS edits waited for disk and differed by less than 0.14 ms between modes.

## Axum, Gin and Blood HTTP

Each app served 1 KiB values over HTTP on loopback. Each embedded app owned its own directory. Nine rotating rounds yielded 900 reads and 180 writes per backend. Only Gin has SQL controls here. [Reproduce the bucket tests](HTTP.md).

| Workload | Standalone | Embedded | MySQL | PostgreSQL | SQLite | Embedded time saved |
|---|---:|---:|---:|---:|---:|---:|
| Axum GET | 0.149 / 0.247 | 0.133 / 0.243 | — | — | — | +10.5% |
| Axum PUT | 4.992 / 5.371 | 4.930 / 5.378 | — | — | — | +1.2% |
| Gin GET | 0.169 / 0.296 | 0.116 / 0.221 | 0.205 / 0.397 | 0.203 / 0.323 | 0.155 / 0.296 | +31.6% |
| Gin PUT | 5.018 / 6.339 | 5.040 / 5.613 | 9.110 / 11.413 | 5.063 / 8.625 | 14.795 / 16.782 | -0.5% |
| Blood GET | 0.116 / 0.214 | 0.093 / 0.195 | — | — | — | +19.8% |
| Blood PUT | 5.024 / 6.070 | 4.993 / 5.298 | — | — | — | +0.6% |

The three apps also read each other’s writes through one server. Embedding saved between 10.5% and 31.6% on GET requests. Both modes took about 5 ms per durable PUT.

## WordPress and Django

Both paths use SQLite for SQL execution and EmperorDB for block storage. The standalone path keeps a server running. In the embedded PHP test the database is opened during each HTTP request. The in-process WordPress API measurements start after WordPress has loaded. The two sets of timings capture different parts of a request.

[WordPress 7.2](wordpress) used 100 posts and four rounds of 12 timed samples per operation. [Django 6.0.11](django) used 10,000 rows and four rounds of 40 samples per operation. Its list returns 20 rows, and transaction20 increments 20 counters atomically. Both runs verified the final data after reopening. Use `EMPEROR_LIB_DIR` with the C release to include embedded mode. For WordPress add `--posts 100 --samples 12 --rounds 4`.

| Workload | Standalone | Embedded | MySQL | PostgreSQL | SQLite | Embedded time saved |
|---|---:|---:|---:|---:|---:|---:|
| WordPress REST post | 24.263 / 38.194 | 39.632 / 50.047 | 13.454 / 20.773 | — | 18.568 / 22.104 | -63.3% |
| WordPress REST list | 26.303 / 32.207 | 44.246 / 79.272 | 14.908 / 18.637 | — | 21.974 / 24.529 | -68.2% |
| WordPress get_post | 0.295 / 0.547 | 0.210 / 0.383 | 0.051 / 0.093 | — | 0.212 / 0.406 | +28.9% |
| WordPress get_posts | 4.631 / 5.438 | 3.962 / 5.356 | 1.140 / 2.215 | — | 3.947 / 4.909 | +14.5% |
| WordPress update_post_meta | 21.990 / 51.105 | 20.409 / 22.946 | 8.587 / 26.688 | — | 15.908 / 19.224 | +7.2% |
| WordPress wp_update_post | 137.755 / 303.699 | 129.503 / 152.591 | 27.928 / 67.635 | — | 62.918 / 84.639 | +6.0% |
| Django slug | 0.149 / 0.290 | 0.103 / 0.122 | 0.137 / 0.347 | 0.223 / 0.492 | 0.104 / 0.135 | +30.6% |
| Django list | 0.209 / 0.456 | 0.166 / 0.328 | 0.238 / 0.567 | 0.298 / 0.664 | 0.214 / 0.336 | +20.9% |
| Django increment | 19.954 / 21.924 | 19.843 / 21.253 | 5.657 / 11.296 | 5.089 / 5.632 | 14.968 / 16.670 | +0.6% |
| Django transaction20 | 22.963 / 39.971 | 21.978 / 32.964 | 11.353 / 19.239 | 9.450 / 14.635 | 16.985 / 18.714 | +4.3% |

The REST request and the PHP method show why the timing boundary matters. A WordPress REST post took 63.3% longer embedded, while `get_post` after startup took 28.9% less time. MySQL was fastest on all six WordPress operations. For Django, embedding saved 20.9% on the list. For a counter update, MySQL and PostgreSQL both took under 6 ms and each EmperorDB path took about 20 ms.
