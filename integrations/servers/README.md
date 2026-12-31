# One app server and one database server

Each timed run uses one data source. The HTTP client runs in a separate process. The Node.js app does the routing, asks the selected database for rows and writes the HTTP response.

```text
Load generator  →  Express or Fastify  →  persistent TCP connections
                                          ├─ MySQL
                                          ├─ PostgreSQL
                                          └─ EmperorDB standalone server (TLS)
```

The embedded reference uses a separate copy of the same data in the app process. The savings columns always use the TCP path for EmperorDB.

## Run locally

From the repository's `integrations` directory, with Node.js 26.1 or later and MySQL and PostgreSQL installed, run as an ordinary user.

    export EMPEROR_SERVER=/path/to/emperordb-server
    npm ci
    npm run bench:servers -- 4 1000 1,10

The arguments set rounds, requests per round and concurrent clients. Multiples of four rounds give each database equal turns in each position. The script starts temporary instances on loopback with fresh data directories and OS-assigned ports. It stops them and removes the directories on exit. It leaves existing databases alone. If `mysqld` and `initdb` are outside PATH, set `MYSQL_HOME` and `PG_HOME` to the installation directories containing each `bin` folder.

## Run on two machines

Use isolated test machines. These disposable services use local trust and contain synthetic data. Keep their ports on loopback. On both hosts, use the same checkout and run `npm ci` in `integrations`.

1. On the database host, run `EMPEROR_SERVER=/path/to/emperordb-server npm run bench:db`. Leave it running. It prints an SSH command with the actual ports.
2. On the app host, run that command with your database host and SSH account. Keep the tunnel open. It carries the same three TCP protocols over the network.
3. Copy the private address file printed by the database host over SSH. On the app host supply its contents through the environment and use the exact forwarded EmperorDB port in the printed command. Delete the copied file after use.

       EMPEROR_URL="$(cat /private/path/address)" MYSQL_PORT=14761 PG_PORT=14762 npm run bench:app -- 4 1000 1,10

4. Stop SSH and the database script with Ctrl-C when finished.

Report network round-trip time and host details with results. The forwarded connections include SSH overhead. Loopback measurements do not measure a second machine's network latency.

## How to read the output

Each cell gives the median elapsed milliseconds per batch, throughput derived from that time and the median of each round's 99th-percentile latency in milliseconds. Negative savings mean the EmperorDB TCP request took longer than the corresponding SQL path.

- **Prepared** uses mysql2 prepared statements and pg named queries. **TypeORM** and **Sequelize** use their own query APIs on each SQL database. The SQL rows use the same projection, filters, ordering and limits.
- The runner seeds the database offline, closes it, starts the released standalone binary, then connects with a dedicated read-only key using `emperordb/client`. Queries use `findOne` and `find` with the same model mapping as the embedded reference. EmperorDB uses TLS on loopback. The SQL controls use plain TCP.
- Every database contains 10,000 posts, a unique slug and an index on author and slug. The slug query reads one row. The list reads ten rows in slug order for one author. The HTTP workloads read by slug and include the whole response body. There is no result cache.
- Each database client has up to ten persistent connections. The EmperorDB client can pipeline requests on a connection. Each client issues its next request after receiving the previous answer. The clocks include waiting for a connection.
- After warm-up, the runner rotates database order each round. It checks every answer against the seed outside the timer. The embedded and external EmperorDB paths repeat the same operations across SQL client modes.
- These are warm reads. Database setup, writes, commits and recovery are outside the measurement. Run on idle machines for comparisons. Record CPU load, especially if the app and databases share a host.
