# The protocol of the EmperorDB server

One TCP connection, numbers in little-endian order, texts in UTF-8. A client may send many requests without waiting; each has a number, and its answer carries the same one. Answers to requests of one connection come in the order of the requests.

## Messages

| Bytes | Request | Answer |
|---|---|---|
| 4 | length of all that follows, up to 16 MB | the same |
| 4 | number, chosen by the client | the same number |
| 1 | what to do | status: one of the `EMPEROR_` codes of `include/emperordb.h` |
| … | the rest depends on what to do | the result; nothing after an error, unless the request says otherwise |

A message that is too long, or that is no message, ends the connection. A request that is a message but makes no sense is `BAD_ARGUMENT`, and the connection goes on.

A value is one byte for its kind and then: 0 null; 1 bool, one byte; 2 i32, four; 3 i64, eight; 4 text or bytes, a length of four bytes and the bytes. A name is a length of two bytes and the bytes. A row is a count of two bytes, and for each value the number of its field, two bytes, and the value.

## Login

The server speaks first, 60 bytes: `EMPEROR`, the version 1 as a byte, the salt of the password (16 bytes), the rounds (4 bytes) and 32 random bytes. The client answers with 64 bytes: 32 random bytes of its own and its proof. The server says `OK` and gives its own proof, 33 bytes; after a wrong one it waits a second, says `BAD_ARGUMENT` in one byte and ends the connection. A login may take ten seconds, and nothing else is answered before it. A client may send its first requests right behind its proof.

The proofs are those of SCRAM-SHA-256: the password is never sent, and what the server has stored is not enough to log in.

```
key    = PBKDF2-HMAC-SHA-256(password, salt, rounds)
client = HMAC(key, "Client Key")        stored = SHA-256(client)
all    = the 60 bytes of the server + the 32 random bytes of the client
proof of the client = client XOR HMAC(stored, all)
proof of the server = HMAC(HMAC(key, "Server Key"), all)
```

The connection is not encrypted. The server listens on 127.0.0.1 unless it is told otherwise; between machines use a tunnel (SSH, WireGuard) or a private network.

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

After an error of `table` comes the place in the description that is wrong, four bytes, or -1. After an error of `transaction` comes the number of the condition or change that failed, two bytes, counted from 0 through both.

The numbers of tables and buckets are good for one connection. When another client opens a table with a changed description, its old number gives `OTHER_TABLE`.

## What an answer promises

An answer to a change comes after the disk has it. So does an answer that shows a change of somebody else: nobody is told of something that a power failure can still take back. All clients that change something at the same time share one sync.

## Transactions

A transaction is one message, so no client can keep the others waiting. It has all changes and the conditions under which they may be made. A condition names a row and what some of its fields must still be, or that the row must not be there. If one does not hold, nothing is changed and the answer says which one it was. To change something that depends on what was read: read, compute, send the change with what was read as its condition, and start again if it no longer holds.
