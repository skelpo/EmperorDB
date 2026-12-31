# File formats

All numbers are little-endian. A page is 16,384 bytes, a block 4,096. `crc` is CRC-32C as `crc32c` of `@perryts/native` gives it.

## `pages`
Page `n` starts at byte `n * 16384`.

| Bytes | Field |
| --- | --- |
| 0-3 | crc of bytes 4 to 16,383 |
| 4-7 | page number |
| 8-15 | sequence number of the last change |
| 16 | type: 1 meta, 2 leaf, 3 inner, 4 free, 5 part of a long value, 6 shared by pieces of long values |
| 17 | format version, 2 |
| 18-19 | slot count; in a page of type 6 the mask of its slots in use (1) and their kind (1) |
| 20-21 | start of the cell area, 16,384 when it is empty |
| 22-23 | unused bytes inside the cell area |
| 24-27 | next page of the free list or of the long value; 0 is the end of the list. In the last page of a value it has no meaning. In a page of type 6 the next page of its list |
| 28-31 | 0; in a page of type 6 the page before it in its list |
| 32- | slots of 2 bytes: where the cell starts in the page |

A cell is key length (2), value length (2), key, value. Cells grow down from the end of the page. In an inner page a value is the number of the child (4), and the first key is empty.

A value of 4,097 to 262,144 bytes is long: it is not in the cell. It fills as many pages of its own as it can. Its rest is counted in eighths of a page, 2,044 bytes, rounded up. A rest of seven or eight eighths gets a page of its own too. A smaller one is cut into at most two pieces, the larger one first: half a page (kind 2), a quarter (kind 1), an eighth (kind 0), each at most once.

The cell has 0x8000 + 12 + 4 for each piece as value length, and as value the length (4), the first and the last page of its own (4 each, 0 when it has none), then for each piece its page * 8 + its slot (4). Each page of type 5 has the next 16,352 bytes of the value from byte 32 on. A page of type 6 has 8, 4 or 2 slots from byte 32 on, all of the same kind. In both, what comes after the end of the value has no meaning, nor has a slot that is not in use.

The pages of type 6 with a slot that is free are in a list, one for each kind. The meta page has the first page of each. A page without a free slot is in none and has 0 as next page and as the one before; a page whose last slot becomes free goes to the free list. A new piece gets the first free slot of the first page in its list, and a page comes to the front when it gets into a list.

When a long value goes, the last page of its own gets the first free page as next page, and its first page becomes the first free page. So the free list has pages of type 4 and 5.

Page 0 is the meta page. From byte 32: `ENGPAGES`, checkpoint sequence (8), log generation (8), page count (4), first free page (4). From byte 64 the 1,000 trees, 16 bytes each: root (4), height (4), row count (8). A tree without rows has no page, and zeros here. From byte 16,064 the first page of type 6 with a free slot, for the kinds 0, 1 and 2 (4 each).

## `log-0`, `log-1`
Generation `g` is in `log-(g % 2)`. Block 0: crc of bytes 4 to 4,095 (4), version 1 (4), `ENGLOG\0\0`, generation (8), first sequence number (8), zeros.

A record:

| Bytes | Field |
| --- | --- |
| 0 | version, 1 |
| 1 | type, 1: transaction |
| 2-3 | flags; 1: first record of a group |
| 4-7 | payload length, 1 to 524,288 |
| 8-11 | shard, 0 |
| 12-15 | crc of the generation (8 bytes), then bytes 0 to 11, then 16 to the end of the payload |
| 16-23 | sequence number |
| 24-31 | sequencer position, 0 |
| 32-39 | timestamp |
| 40-47 | reserved, 0 |
| 48- | payload: the changes of the transaction, one after the other |

A change: tree (4), less than 1,000, operation 1 put or 2 delete (1), 0 (1), key length (2), value length (4), key, value. A transaction has one record and one sequence number, so its checksum decides over all of its changes. One that is larger than a record, or has a value of more than 262,144 bytes, is not in the log at all: a checkpoint begins and ends with it, so its number is the last one of the checkpoint, and the log goes on after it.

Records of a group follow each other without gaps. A group starts at a block and is padded with zeros to the end of its last block.

## `journal`
Header: crc of the rest of the header (4), version 1 (4), `ENGJRNL\0`, page count (4), 0 (4), checkpoint sequence (8), then page number (4) and page crc (4) for each page, then zeros up to a multiple of 16,384. After a close the file may be empty: `pages` has everything. The pages follow in the same order.

The first page is the meta page. The others have no fixed order.

## Which file has what
A checkpoint brings `pages` to the state after change `S`. It begins when all changes up to `S` are in the log of generation `g`, and until it has ended the next ones go to the log of generation `g + 1`, whose first sequence number is `S + 1`. It writes the journal, syncs it, writes the pages to their places and syncs `pages`. Before the header of the journal is written, the header of log `g + 1` is on the disk. In an open it is there before anything of the journal is written: an open that was cut off may have left parts of the same journal, and these can be whole again before the sync. Log `g` stays as it is until the checkpoint has ended, and only then can another one begin.

Whoever makes a database or a copy of one first makes an empty `pages-new` and syncs the folder, then writes all four files, syncs them and the folder, gives `pages-new` the name `pages`, and syncs the folder again. It has the folder locked meanwhile (`flock`; on Windows, where a folder has no lock, by a file `making` in it that only one can open and that goes away with it). So the names say what a folder has:

- `pages` is there: a database. If it makes no sense it was damaged, and nothing may be made over it.
- No `pages`, but `pages-new`: a database whose making has not ended. It can be made again.
- Neither, but one of the other files: a database that has lost its pages. This is damage too.

An open therefore does this:

1. If the journal is whole, with all of its pages, it writes these to their places and syncs `pages`.
2. It reads the meta page and does the changes of the log it names again, up to the last whole group.
3. If the other log has the next generation and begins with the next sequence number, a checkpoint was open. It makes that one again, from the state it has now, and then does the changes of the other log.
4. It makes a checkpoint, so that nothing is ever written behind the leftovers of a crash. Its generation is higher by three, not by one: the other log can have records of the next generation whose header was lost. They never counted, and must not be taken for new ones later.

## Rows
The value of a row in the tree of a table. The fields have the order and the kinds that the version of the table says.

| Bytes | Field |
| --- | --- |
| 0-1 | version of the table |
| 2-3 | 0 |
| 4-11 | sequence number of the change that wrote it |
| 12- | one bit a field, the lowest first: 1 is null |
| then | the fields without gaps: bool 1 byte, i32 4, i64 8, and for a text 4: where it ends in the row. A null is 0, or for a text the end of the one before |
| then | the texts, one after the other |

A text that is stored outside of the row has 0x80000000 added to its end, and in the row only its length (4).

A row has at most 4,096 bytes, so that it is always in its cell. When it would have more, its longest texts are stored outside until it fits, but never one that is in an index. Versions after 0.3.0 also store texts of 512 bytes or more outside, the longest first, until the row has at most 1,024 bytes. A reader needs to know neither rule: the row says where each text is.

## Tables
Field 0 of a row is its id, an i64. A table has one tree for its rows, one for its outside texts, and one for each index. One transaction changes all of them.

| Tree | Key | Value |
| --- | --- | --- |
| rows | id | the row |
| outside texts | id, then the number of the field (1) | the text |
| an index | its fields, then id | nothing |

In a unique index no two rows have the same fields, except when one of them is null.

A row can have an older version than the table. Then it has the first fields only, as many as that version has. The others have the value that the catalog has for them, or are null.

## The catalog
Tree 0. A key that starts with 1 has the name of a table behind it, 1 to 255 bytes. The value is its definition:

| Bytes | Field |
| --- | --- |
| 0 | format of the definition, 1 |
| 1 | number of indexes |
| 2-3 | number of fields, 1 to 256 |
| 4-7 | tree of the rows |
| 8-11 | tree of the outside texts |
| 12-13 | the version of the table |
| 14-15 | 0 |
| 16- | for each version, the first one first: how many fields it has (2) |
| then | for each field: kind (1 bool, 2 i32, 3 i64, 4 text), how (1), length of the name (1), name, and when how is 4 the length of its value (1) and the value |
| then | for each index: tree (4), state (1), 1 when it is unique, number of its fields (1), length of the name (1), then for each field its number and 1 when it sorts down, then the name |

How a field is: 0 it has a value in every row, 1 it may be null, 3 it was dropped, 4 it has a value in every row, and those that are older than the field have the one that is given here. A value is as in a row: bool 1 byte, i32 4, i64 8, or the bytes of a text. A dropped field has no name. It keeps its number and its place in the rows, where it may be null; what a row still has in it goes with the next change of that row.

Two definitions of an index are for the same one when the fields and whether it is unique are the same. The name has no meaning.

The state of an index is 0 when it has all rows, 1 while it is being built, and 2 when nobody uses it any more and its entries are taken out. While it is being built it has the rows whose id is below a certain one. That id is in the catalog too, as a key of fields has it: the key is 2, then the tree of the index (4). Without it the index has no rows yet.

A key that starts with 3 has the name of a bucket behind it, 1 to 255 bytes. The value is its tree (4), which has keys and values of the program.

A definition has at most 131,072 bytes.

## Keys
The bytes of a key sort as its fields do, one after the other.

| Field | Bytes |
| --- | --- |
| one that may be null | 0 for null, and nothing more; else 1, then the value |
| bool | 0 or 1 |
| i32, i64 | the highest byte first, with the highest bit turned round |
| text | its bytes, with 0 255 for each 0, then 0 0 |
| one that sorts down | all of its bytes, also the first one of a null, as 255 minus the byte |
