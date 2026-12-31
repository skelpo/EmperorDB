# App and database servers on loopback

Sample run on 31 December 2026, Apple M1 Max (10 logical CPUs), macOS 27.2.1, Node.js 26.5.1. MySQL 9.6.0, PostgreSQL 16.13 and EmperorDB 0.1.0 ran in separate processes on the same host as the app and load generator. The SQL clients used mysql2 3.27.0 and pg 8.23.1. The ORM tests used TypeORM 0.3.31 and Sequelize 6.37.8. The HTTP tests used Express 5.3.0 and Fastify 5.12.10.

**The host was busy with unrelated work.** The one-minute system load went from 53.5 to 69.6. Even the same EmperorDB TCP lookup varied from 80 to 230 ms per 1,000 sequential requests across runs with different SQL clients. Use this sample to check the setup. Repeat on idle hosts before drawing conclusions about performance.

[Method and instructions](README.md) for running on one or two machines. The command for this sample, from `integrations`, was

    npm run bench:servers -- 4 1000 1,10,100

Four timed rounds of 1,000 operations on 10,000 rows, with database order rotated. Every result matched the seed. Each database cell shows **elapsed ms / operations per second / p99 ms**. Savings compare the EmperorDB TCP time with the corresponding SQL time. Negative numbers mean the TCP server took longer. The embedded column shows the same app reading its local copy.

| Workload | Clients | MySQL | PostgreSQL | EmperorDB TCP | Embedded | vs MySQL | vs PostgreSQL |
|---|---|---|---|---|---|---|---|
| Prepared slug | 1 | 224.52 / 4454 / 2.06 | 189.91 / 5266 / 2.08 | 230.08 / 4346 / 1.99 | 7.39 / 135358 / 0.04 | -2.5% | -21.2% |
| Prepared list 10 | 1 | 243.43 / 4108 / 2.36 | 184.58 / 5418 / 1.55 | 201.91 / 4953 / 1.90 | 41.83 / 23904 / 0.26 | 17.1% | -9.4% |
| Express / Prepared | 1 | 984.62 / 1016 / 5.70 | 858.70 / 1165 / 4.45 | 1456.59 / 687 / 8.69 | 556.90 / 1796 / 4.21 | -47.9% | -69.6% |
| Prepared slug | 10 | 105.75 / 9456 / 6.17 | 39.92 / 25049 / 1.87 | 50.34 / 19866 / 2.14 | 7.22 / 138558 / 0.49 | 52.4% | -26.1% |
| Prepared list 10 | 10 | 104.73 / 9548 / 10.48 | 131.31 / 7616 / 8.82 | 71.11 / 14062 / 2.58 | 46.25 / 21624 / 2.74 | 32.1% | 45.8% |
| Express / Prepared | 10 | 235.98 / 4238 / 11.28 | 161.97 / 6174 / 6.27 | 174.77 / 5722 / 6.06 | 120.55 / 8295 / 5.70 | 25.9% | -7.9% |
| Prepared slug | 100 | 44.21 / 22621 / 8.35 | 36.69 / 27255 / 6.60 | 41.00 / 24389 / 7.49 | 5.99 / 167032 / 1.22 | 7.3% | -11.8% |
| Prepared list 10 | 100 | 69.33 / 14424 / 16.72 | 46.14 / 21673 / 8.13 | 61.39 / 16289 / 10.11 | 30.05 / 33273 / 4.48 | 11.5% | -33.1% |
| Express / Prepared | 100 | 172.66 / 5792 / 36.43 | 143.15 / 6985 / 28.48 | 93.45 / 10701 / 19.62 | 99.52 / 10048 / 21.57 | 45.9% | 34.7% |
| TypeORM slug | 1 | 192.70 / 5189 / 1.47 | 220.64 / 4532 / 1.53 | 80.16 / 12474 / 0.62 | 5.99 / 166815 / 0.02 | 58.4% | 63.7% |
| TypeORM list 10 | 1 | 201.87 / 4954 / 1.54 | 455.42 / 2196 / 4.24 | 248.52 / 4024 / 1.82 | 39.66 / 25216 / 0.19 | -23.1% | 45.4% |
| Express / TypeORM | 1 | 633.32 / 1579 / 4.64 | 1039.51 / 962 / 6.58 | 406.14 / 2462 / 3.16 | 441.18 / 2267 / 3.78 | 35.9% | 60.9% |
| TypeORM slug | 10 | 76.25 / 13115 / 3.80 | 76.05 / 13150 / 3.09 | 29.94 / 33395 / 1.03 | 6.07 / 164669 / 0.20 | 60.7% | 60.6% |
| TypeORM list 10 | 10 | 112.82 / 8864 / 5.29 | 193.22 / 5176 / 19.72 | 96.27 / 10388 / 4.36 | 49.02 / 20398 / 1.84 | 14.7% | 50.2% |
| Express / TypeORM | 10 | 391.48 / 2554 / 37.03 | 402.91 / 2482 / 30.03 | 259.18 / 3858 / 46.73 | 232.01 / 4310 / 28.80 | 33.8% | 35.7% |
| TypeORM slug | 100 | 80.17 / 12473 / 20.75 | 86.87 / 11511 / 13.55 | 27.64 / 36179 / 5.04 | 5.58 / 179084 / 0.68 | 65.5% | 68.2% |
| TypeORM list 10 | 100 | 95.98 / 10419 / 21.79 | 103.02 / 9707 / 21.49 | 78.47 / 12744 / 13.38 | 41.31 / 24206 / 7.18 | 18.2% | 23.8% |
| Express / TypeORM | 100 | 142.92 / 6997 / 24.80 | 139.41 / 7173 / 24.98 | 106.07 / 9428 / 19.85 | 88.94 / 11244 / 18.61 | 25.8% | 23.9% |
| Sequelize slug | 1 | 261.90 / 3818 / 1.99 | 313.53 / 3190 / 2.61 | 113.65 / 8799 / 1.03 | 5.85 / 170993 / 0.01 | 56.6% | 63.7% |
| Sequelize list 10 | 1 | 397.74 / 2514 / 2.92 | 542.60 / 1843 / 3.98 | 263.35 / 3797 / 2.12 | 38.59 / 25912 / 0.16 | 33.8% | 51.5% |
| Fastify / Sequelize | 1 | 1175.65 / 851 / 6.55 | 1504.08 / 665 / 10.36 | 707.67 / 1413 / 6.63 | 288.72 / 3464 / 3.29 | 39.8% | 52.9% |
| Sequelize slug | 10 | 140.29 / 7128 / 6.27 | 221.74 / 4510 / 18.46 | 67.19 / 14884 / 7.82 | 6.64 / 150562 / 0.28 | 52.1% | 69.7% |
| Sequelize list 10 | 10 | 157.96 / 6331 / 13.87 | 132.46 / 7550 / 11.49 | 84.93 / 11774 / 9.68 | 56.05 / 17843 / 5.36 | 46.2% | 35.9% |
| Fastify / Sequelize | 10 | 257.50 / 3883 / 12.72 | 313.35 / 3191 / 16.49 | 152.50 / 6557 / 8.57 | 180.64 / 5536 / 11.74 | 40.8% | 51.3% |
| Sequelize slug | 100 | 191.74 / 5216 / 71.14 | 230.42 / 4340 / 66.25 | 44.46 / 22490 / 8.97 | 8.67 / 115327 / 2.25 | 76.8% | 80.7% |
| Sequelize list 10 | 100 | 221.49 / 4515 / 74.32 | 229.20 / 4363 / 73.90 | 102.11 / 9793 / 31.07 | 69.85 / 14316 / 27.34 | 53.9% | 55.4% |
| Fastify / Sequelize | 100 | 199.15 / 5021 / 53.30 | 215.79 / 4634 / 55.00 | 110.18 / 9076 / 29.11 | 124.07 / 8060 / 38.37 | 44.7% | 48.9% |
