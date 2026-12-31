# Node.js server benchmark with EmperorDB 0.3.0

31 December 2026 on an Apple M1 Max with 10 logical CPUs, macOS 27.2.1 and Node 26.5.1. The machine was busy. One-minute load started at 14.1 and ended at 15.5. The app, load generator and databases shared a host. MySQL 9.6.0 and PostgreSQL 16.13 used plain TCP on loopback. EmperorDB ran the standalone server with authenticated TLS or used the library inside Node. TypeORM 0.3.31 and Sequelize 6.37.8 supplied the table definitions. The HTTP cases used Express 5.3.0 and Fastify 5.12.10.

[Reproduce](README.md) with `EMPEROR_SERVER=/path/to/emperordb-server npm run bench:servers -- 4 1000 1,10`. Each database cell shows median elapsed milliseconds per 1,000 operations / operations per second / median p99 milliseconds over four rounds. Last two columns compare standalone EmperorDB elapsed time with each SQL server. Every response matched the expected result.

| Workload | Clients | MySQL | PostgreSQL | EmperorDB TLS | Embedded | vs MySQL | vs PostgreSQL |
|---|---|---|---|---|---|---|---|
| Prepared slug | 1 | 88.80 / 11262 / 0.28 | 64.46 / 15514 / 0.19 | 118.59 / 8433 / 0.30 | 6.88 / 145322 / 0.02 | -33.5% | -84.0% |
| Prepared list 10 | 1 | 96.39 / 10375 / 0.34 | 76.90 / 13004 / 0.23 | 121.81 / 8210 / 0.34 | 16.85 / 59342 / 0.04 | -26.4% | -58.4% |
| Express / Prepared | 1 | 329.57 / 3034 / 0.90 | 329.65 / 3033 / 0.92 | 389.34 / 2568 / 1.00 | 184.93 / 5407 / 0.64 | -18.1% | -18.1% |
| Prepared slug | 10 | 29.38 / 34034 / 0.80 | 25.79 / 38781 / 0.64 | 18.24 / 54812 / 0.47 | 5.27 / 189728 / 0.09 | 37.9% | 29.2% |
| Prepared list 10 | 10 | 32.67 / 30606 / 0.92 | 33.43 / 29914 / 0.72 | 28.65 / 34910 / 0.64 | 16.51 / 60584 / 0.32 | 12.3% | 14.3% |
| Express / Prepared | 10 | 82.49 / 12123 / 3.13 | 77.76 / 12860 / 2.40 | 103.69 / 9644 / 3.57 | 64.88 / 15412 / 3.13 | -25.7% | -33.3% |
| TypeORM slug | 1 | 119.20 / 8389 / 0.37 | 134.20 / 7451 / 0.56 | 121.78 / 8211 / 0.28 | 4.38 / 228146 / 0.01 | -2.2% | 9.3% |
| TypeORM list 10 | 1 | 163.66 / 6110 / 0.46 | 154.70 / 6464 / 0.43 | 132.16 / 7567 / 0.35 | 14.34 / 69730 / 0.02 | 19.3% | 14.6% |
| Express / TypeORM | 1 | 338.22 / 2957 / 1.05 | 358.25 / 2791 / 1.12 | 334.13 / 2993 / 0.90 | 181.04 / 5524 / 0.75 | 1.2% | 6.7% |
| TypeORM slug | 10 | 44.98 / 22234 / 1.52 | 58.50 / 17094 / 2.00 | 18.91 / 52892 / 0.70 | 4.59 / 217911 / 0.09 | 58.0% | 67.7% |
| TypeORM list 10 | 10 | 55.68 / 17959 / 1.76 | 69.08 / 14476 / 2.38 | 31.93 / 31322 / 0.82 | 15.65 / 63912 / 0.29 | 42.7% | 53.8% |
| Express / TypeORM | 10 | 123.58 / 8092 / 3.79 | 120.36 / 8308 / 4.34 | 103.89 / 9625 / 3.83 | 77.83 / 12849 / 4.01 | 15.9% | 13.7% |
| Sequelize slug | 1 | 151.16 / 6615 / 0.45 | 131.40 / 7610 / 0.35 | 118.27 / 8456 / 0.30 | 4.63 / 216067 / 0.01 | 21.8% | 10.0% |
| Sequelize list 10 | 1 | 181.39 / 5513 / 0.53 | 157.95 / 6331 / 0.49 | 121.60 / 8224 / 0.33 | 15.39 / 64969 / 0.03 | 33.0% | 23.0% |
| Fastify / Sequelize | 1 | 410.89 / 2434 / 1.25 | 355.18 / 2815 / 0.85 | 362.08 / 2762 / 0.82 | 184.09 / 5432 / 0.83 | 11.9% | -1.9% |
| Sequelize slug | 10 | 55.30 / 18084 / 1.26 | 57.26 / 17465 / 1.28 | 19.01 / 52597 / 0.44 | 4.43 / 225879 / 0.07 | 65.6% | 66.8% |
| Sequelize list 10 | 10 | 62.49 / 16001 / 1.56 | 67.91 / 14724 / 1.80 | 30.80 / 32471 / 0.64 | 14.89 / 67158 / 0.24 | 50.7% | 54.7% |
| Fastify / Sequelize | 10 | 157.47 / 6350 / 5.44 | 186.79 / 5354 / 5.68 | 122.23 / 8181 / 5.78 | 68.73 / 14549 / 4.52 | 22.4% | 34.6% |
