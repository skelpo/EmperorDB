# The protocol of the EmperorDB server

One connection, numbers in little-endian order, texts in UTF-8. A client may send many requests without waiting; each has a number, and its answer carries the same one. Answers to requests of one connection come in the order of the requests. A long query goes on in steps: requests of other connections are answered in between, those of its own wait. All of its answer is from one moment, whatever others change meanwhile. A client that ends its side of the connection before such a query is done gets no answer to it.

## Messages

| Bytes | Request | Answer |
|---|---|---|
| 4 | length of all that follows, up to 128 MiB | length of all that follows |
| 4 | number, chosen by the client | the same number |
| 1 | what to do | status: one of the `EMPEROR_` codes of `include/emperordb.h` |
| … | the rest depends on what to do | the result; nothing after an error, unless the request says otherwise |

A message that is too long, or that is no message, ends the connection. A request that is a message but makes no sense is `BAD_ARGUMENT`, and the connection goes on.

A value is one byte for its kind and then: 0 null; 1 bool, one byte; 2 i32, four; 3 i64, eight; 4 text or bytes, a length of four bytes and the bytes. A name is a length of two bytes and the bytes. A row is a count of two bytes, and for each value the number of its field, two bytes, and the value.

## Connecting

**On the same machine** the server listens on a Unix socket, the file `socket` in the folder of the database. Only programs of the user that runs the server may open it, and they may do everything.

**Over the network** it is TLS 1.3 on a TCP port, and nothing else. Both sides show a key, Ed25519. An address has all that a client needs:

    emperordb://<app>:<secret of the app>@<host>:<port>/<public key of the server>

Secret and key are 32 bytes each, in base64url. The secret is the seed of the private key (RFC 8032). The name is only for people.

TLS wants certificates, so each side makes one around its key that says nothing else. Only the key counts. The certificate of a client must be byte for byte the DER that `js/keys.mjs` makes: X.509 version 3, serial number 1, issuer and subject `CN=emperordb`, valid from 200101000000Z to 99991231235959Z, no extensions, signed by itself. A client must check that the public key in the certificate of the server is the one of the address, and send nothing before. Names and authorities do not matter.

**The greeting.** The server speaks first, 8 bytes: `EMPEROR` and the version, 1. A 0 instead of the version means that the server does not know this key; then it ends the connection. After the greeting the client may send its requests.

What an app may do is part of its connection. `read` is requests 1, 2, 6, 7, 8, 9, 12, 13, 17 and 18; `write` is also 3, 4, 5, 10, 11, 14 and 16; `manage` is all. Without `manage`, 2 and 9 open only what is there already, and 2 only with the description that the others use. What is not allowed gives the status 13, which only the server has. When an app is removed or gets another right, its connections end.

## Requests

| | What | Asks | Gives |
|---|---|---|---|
| 1 | ping | | |
| 2 | table | name, description as in the guide | number of the table, then name and kind of each field |
| 3 | insert | table, row | id |
| 4 | update | table, id, row | whether it was there |
| 5 | delete | table, id | whether it was there |
| 6 | get | table, id | row, or NOT_FOUND |
| 7 | query | table, index, values, whether the last one is `from`, most rows | rows, and whether there are more |
| 8 | count | table | rows of the table |
| 9 | bucket | name | number of the bucket |
| 10 | put | bucket, key, value | |
| 11 | remove | bucket, key | whether it was there |
| 12 | value | bucket, key | value, or NOT_FOUND |
| 13 | scan | bucket, first key, most entries | keys and values, and whether there are more |
| 14 | transaction | conditions, then requests 3, 4, 5, 10, 11 and 16 | the result of each |
| 15 | backup | name of the copy | |
| 16 | add | table, id, row: what to add to these numbers | |
| 17 | limit | 1 read, 2 write, 3 manage | |
| 18 | find | table and [query plan](#find-18) | projected rows, count or groups |

`limit` takes rights away from this connection for good. After an error of `table` comes the place in the description that is wrong, four bytes, or -1. After an error of `transaction` comes the number of the condition or change that failed, two bytes, counted from 0 through both.

The numbers of tables and buckets are good for one connection. When another client opens a table with a changed description, its old number gives `OTHER_TABLE`.

## Find (18)

Version 1 keeps operations 1 through 17 unchanged. Upgrade the server before using 18 or sending requests larger than 16 MiB. The server runs the plan on the table. The client chooses the index and translates field names into zero-based positions from the table reply. See `js/find.mjs` for the planner and `js/client.mjs` for the encoder.

Integers below are unsigned except for `i64`. A `name` and a typed `value` use the encodings above.

| Request part | Encoding, in order |
|---|---|
| Header | table u32, mode u8 (0 rows, 1 count, 2 groups, 3 chosen groups), index name (empty for id) |
| Index alternatives | u32 count (1–65,535), then each alternative below |
| One alternative | u16 number of equal fields, their values in index order, u8 flags, optional upper then lower value |
| Remaining conditions | u32 count (at most 1,048,576), then each condition below |
| One condition | group u32, field u16, operator u8, value unless the operator is 9 or 10 |
| Count | End of request |
| Rows | order name, empty to keep index order |
| Groups | grouping fields as a name, per i64 (0 disables rounding), u16 count of numeric fields to total, their u16 positions |
| Chosen groups | the same as groups, u16 count of conditions, each a total, operator u8 (1–6) and i64; u16 count of order parts, each a total and u8 (1 for descending). At most 8 of each |
| A total | u32 number among those requested, u8 value (0 sum, 1 minimum, 2 maximum, 3 non-null count, 4 rows of the group), u32 number of the total whose sum is taken off a sum, or 4,294,967,295 |
| Both rows and groups | skip i64, limit i64 (−1 for all), u16 count of projected fields, their distinct u8 positions in output order |

For an unrestricted scan send one alternative with zero equal fields and zero flags. Flag 1 adds an inclusive end and flag 2 an inclusive start, both on the next field in index order. Send disjoint alternatives because their results are concatenated. Use remaining conditions for strict bounds. Consecutive conditions with the same group number are joined by OR, groups by AND. Operators 1 through 10 are `=`, `!=`, `<`, `<=`, `>`, `>=`, `has`, `starts`, `is null`, `is not null`. A client can retry a read with a different plan if an index is still being built (status 11).

A count reply contains one i64. A rows or groups reply starts with a u32 row count and a u8 continuation flag, then each row in projection order. Each field begins with 0 for null or 1 for present, followed when present by its payload without the kind byte. An empty projection contributes zero bytes. Servers up to 0.3 answer mode 3 with status 2. For a group, the fields are from a representative row. Round each i64 grouping key down to a multiple of `per` when it exceeds 1. Each group also carries its row count as i64 and four i64 numbers for each requested numeric field in request order (sum, minimum, maximum, non-null count). A zero non-null count makes the minimum and maximum null.

The server stops at a row boundary after 8 MiB or 65,536 results. When the flag is 1, repeat the plan with skip increased by the number returned and any finite limit decreased by that number. The final reply can be empty. Each request is an independent read.

## What an answer promises

An answer to a change comes after the disk has it. So does an answer that shows a change of somebody else: nobody is told of something that a power failure can still take back. All clients that change something at the same time share one sync.

## Transactions

A transaction is one message, so no client can keep the others waiting. It has all changes and the conditions under which they may be made. A condition names a row and what some of its fields must still be, or that the row must not be there. If one does not hold, nothing is changed and the answer says which one it was. To change something that depends on what was read: read, compute, send the change with what was read as its condition, and start again if it no longer holds.
