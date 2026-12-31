/* EmperorDB: an embedded database for tables, and for keys and values. MIT licence, Copyright (c) Skelpo GmbH.
 *
 * How to use it:
 * - Text and names are UTF-8 bytes with their length, without a 0 at the end. The library copies what it is given.
 * - Most functions return one of the EMPEROR_ codes; 0 is good. After IO_ERROR, DAMAGED or TOO_SMALL a database takes no
 *   further calls: emperor_status says so. Close it and open it again; everything that was committed is there.
 * - A change lasts once emperor_commit has returned EMPEROR_OK, also when the power fails. Many changes for one commit are
 *   much faster than a commit for each.
 * - One process can have a database open for changes. In a program, one thread at a time may use it and everything that
 *   belongs to it: with several threads, put a lock around it.
 */
#ifndef EMPERORDB_H
#define EMPERORDB_H

#include <stdbool.h>
#include <stdint.h>

#ifndef EMPEROR_BYTES
#define EMPEROR_BYTES const void *
#define EMPEROR_OUT void *
#endif

#ifdef __cplusplus
extern "C" {
#endif

#define EMPEROR_OK 0
#define EMPEROR_NOT_FOUND 1    /* no such key or row, the end of a query, or no database in the folder */
#define EMPEROR_BAD_ARGUMENT 2 /* a wrong use: nothing has changed */
#define EMPEROR_IO_ERROR 3     /* the disk is full or broken */
#define EMPEROR_DAMAGED 4      /* the files are not what was written */
#define EMPEROR_TOO_SMALL 6    /* memory_mb is not enough for the changes since the last commit */
#define EMPEROR_EXISTS 7       /* a row with this id, or with these values of a unique index, is there */
#define EMPEROR_TOO_LARGE 8    /* a key, a value, a row or a transaction */
#define EMPEROR_IN_USE 9       /* another program has the database open, or the table is open already */
#define EMPEROR_OTHER_TABLE 10 /* the table in the database does not fit to the description: nothing has changed */
#define EMPEROR_MORE 11        /* there is more to do; from a query: its index is not built yet */
#define EMPEROR_READ_ONLY 12

/* ---- The database ---- */

typedef struct emperor_db emperor_db;

#define EMPEROR_CREATE 1    /* make the folder and the database when they are not there */
#define EMPEROR_ONLY_READ 2 /* write nothing; many programs can read at once */

/* `memory_mb` is what it keeps in memory, 0 for 64. Never returns NULL: look at emperor_status. */
emperor_db *emperor_open(EMPEROR_BYTES folder, uint32_t folder_length, uint32_t memory_mb, uint32_t how);
int32_t emperor_status(emperor_db *db);
/* Commits and closes. Close the tables first: with one open it returns BAD_ARGUMENT, and the database stays open.
 * After any other result `db` is gone. */
int32_t emperor_close(emperor_db *db);

/* All changes between begin and end are one: a crash leaves all of them or none. Without a begin each is one of its own.
 * If a change fails with something else than NOT_FOUND, EXISTS or BAD_ARGUMENT, `end` takes all back and returns why.
 * One such group can change up to about half of the memory of `emperor_open`; more is TOO_LARGE. If it has more than 512 KB
 * of changes or a value over 256 KB, `end` waits for the disk, as `commit` does. A commit can cover any number of groups. */
int32_t emperor_begin(emperor_db *db);
int32_t emperor_end(emperor_db *db);
int32_t emperor_undo(emperor_db *db); /* instead of end: takes all back */
int32_t emperor_commit(emperor_db *db);
/* As commit, but the disk works while the program goes on; also more changes can be made meanwhile. `save_start` returns OK
 * when everything is safe already, else MORE: then ask `save_done` now and then, which returns MORE until the disk is done.
 * What is changed after a `save_start` needs another one, after that. All changes up to number `safe_change` are safe, and
 * `last_change` is the number of the last one: so a server knows who may be told. */
int32_t emperor_save_start(emperor_db *db);
int32_t emperor_save_done(emperor_db *db);
uint64_t emperor_last_change(emperor_db *db);
uint64_t emperor_safe_change(emperor_db *db);
int32_t emperor_checkpoint(emperor_db *db); /* never needed: makes the next open faster */
/* Copies the database into a folder that has none, and checks every page. */
int32_t emperor_backup(emperor_db *db, EMPEROR_BYTES folder, uint32_t folder_length);

/* ---- Keys and values: a bucket has keys of 1 to 1,024 bytes in their order, and values of up to 16 MB ---- */

/* The number of the bucket with this name, which is made when it is not there; 0 after an error. */
uint32_t emperor_bucket(emperor_db *db, EMPEROR_BYTES name, uint32_t name_length);
int32_t emperor_put(emperor_db *db, uint32_t bucket, EMPEROR_BYTES key, uint32_t key_length, EMPEROR_BYTES value, uint32_t value_length);
int32_t emperor_delete(emperor_db *db, uint32_t bucket, EMPEROR_BYTES key, uint32_t key_length);
/* Returns how many bytes the value has, -1 when there is none, and -2 when nobody can say: after an error, which
 * emperor_status has, or with the number of no bucket. It is copied only if `out` has room for all of it. */
int32_t emperor_get(emperor_db *db, uint32_t bucket, EMPEROR_BYTES key, uint32_t key_length, EMPEROR_OUT out, uint32_t out_length);

/* All keys from `from` on, in their order. The bucket may change meanwhile. */
typedef struct emperor_scan emperor_scan;
emperor_scan *emperor_scan_new(emperor_db *db, uint32_t bucket, EMPEROR_BYTES from, uint32_t from_length);
int32_t emperor_scan_next(emperor_scan *scan); /* NOT_FOUND at the end */
int32_t emperor_scan_key(emperor_scan *scan, EMPEROR_OUT out, uint32_t out_length); /* as emperor_get */
int32_t emperor_scan_value(emperor_scan *scan, EMPEROR_OUT out, uint32_t out_length);
void emperor_scan_free(emperor_scan *scan);

/* ---- Tables ----
 *
 * A table is described in text, and made when it is not there:
 *
 *   id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc, slug
 *
 * The first field is the id, an i64. The kinds are bool, i32, i64, text, and bytes, which is the same as text. A field has a
 * value in every row unless it is `null`. To change the table, change the description:
 *
 *   a new field        `lang text = 'en'` or `note text null`: rows that are there have the value or null
 *   another name       `headline text was title`
 *   a field that goes  leave it out, and add `; drop title`
 *   an index           add it or leave it out
 *
 * The words `was` and `drop` can stay. A description that does not fit is OTHER_TABLE, and nothing changes. */
typedef struct emperor_table emperor_table;
emperor_table *emperor_table_open(emperor_db *db, EMPEROR_BYTES name, uint32_t name_length, EMPEROR_BYTES description, uint32_t description_length);
int32_t emperor_table_status(emperor_table *table);  /* whether that worked */
int32_t emperor_table_mistake(emperor_table *table); /* where the description makes no sense, in bytes; -1 when it does */
/* A new index of a table with rows is built in steps of at most `most` rows, so that other work can go on. MORE: call it
 * again. OK: nothing is left. EXISTS or TOO_LARGE: the rows do not allow this index, and the table goes on without it. */
int32_t emperor_table_tidy(emperor_table *table, uint32_t most);
uint64_t emperor_table_rows(emperor_table *table);
int32_t emperor_field(emperor_table *table, EMPEROR_BYTES name, uint32_t name_length); /* its number in the description, from 0; -1 */
int32_t emperor_delete_row(emperor_table *table, int64_t id);
void emperor_table_close(emperor_table *table);

/* ---- Rows: one can be used again and again ---- */

typedef struct emperor_row emperor_row;
emperor_row *emperor_row_new(emperor_table *table);
void emperor_row_free(emperor_row *row);
void emperor_row_clear(emperor_row *row); /* forgets all values */

int32_t emperor_set_null(emperor_row *row, uint32_t field);
int32_t emperor_set_bool(emperor_row *row, uint32_t field, bool value);
int32_t emperor_set_i32(emperor_row *row, uint32_t field, int32_t value);
int32_t emperor_set_i64(emperor_row *row, uint32_t field, int64_t value);
int32_t emperor_set_text(emperor_row *row, uint32_t field, EMPEROR_BYTES value, uint32_t value_length);
/* Adds the values that were set as a new row. Without an id it gets the highest one
 * there is and 1; emperor_row_id has it then. */
int32_t emperor_insert(emperor_row *row);
/* Changes the fields that were set, and no other, in the row whose id was set, or else in the one that was read. */
int32_t emperor_update(emperor_row *row);

/* Reads a row, and forgets values that were set. */
int32_t emperor_read(emperor_row *row, int64_t id);
int64_t emperor_row_id(emperor_row *row);
bool emperor_is_null(emperor_row *row, uint32_t field);
bool emperor_get_bool(emperor_row *row, uint32_t field);
int32_t emperor_get_i32(emperor_row *row, uint32_t field);
int64_t emperor_get_i64(emperor_row *row, uint32_t field);
/* Returns how many bytes the text has, -1 for null, and -2 when a long text cannot be read any more: after an error, which
 * emperor_status has, or because the row has changed since it was read. It is copied only if `out` has room for all of it. */
int32_t emperor_get_text(emperor_row *row, uint32_t field, EMPEROR_OUT out, uint32_t out_length);
/* Many fields with one call, for languages in which a call costs more than reading a value. `fields` has a byte with the number of
 * each, and no bytes mean all fields. For each one there is a 0 for null, or a 1 and then the value: 1 byte for a bool, 4 for an
 * i32, 8 for an i64, and for a text 4 with its length and then the text. Numbers have their lowest byte first. Returns how many
 * bytes that is, -1 when no row was read, and -2 as emperor_get_text does or for a field that is not there. Nothing is copied
 * if `out` does not have room for all. */
int32_t emperor_get_row(emperor_row *row, EMPEROR_BYTES fields, uint32_t fields_length, EMPEROR_OUT out, uint32_t out_length);

/* ---- Queries: rows in the order of an index ---- */

typedef struct emperor_query emperor_query;
/* `index` has the fields of an index as the description has them, like "views desc, slug". Empty: by id. */
emperor_query *emperor_query_new(emperor_table *table, EMPEROR_BYTES index, uint32_t index_length);
void emperor_query_free(emperor_query *query);
void emperor_query_clear(emperor_query *query); /* to use it again with other values */
/* What the first field of the index must be, then the second, and so on, for as many as you like. */
int32_t emperor_where_null(emperor_query *query);
int32_t emperor_where_bool(emperor_query *query, bool value);
int32_t emperor_where_i32(emperor_query *query, int32_t value);
int32_t emperor_where_i64(emperor_query *query, int64_t value);
int32_t emperor_where_text(emperor_query *query, EMPEROR_BYTES value, uint32_t value_length);
/* After the last one: the rows start at this value, instead of all having it. */
int32_t emperor_where_from(emperor_query *query);
/* Reads the next row into `row`. NOT_FOUND at the end. The table may change meanwhile. */
int32_t emperor_query_next(emperor_query *query, emperor_row *row);

/* The last value is where the rows end, the ones that have it included. A value to start from can follow: first the end, then
 * `emperor_where_until`, then the start and `emperor_where_from`. */
int32_t emperor_where_until(emperor_query *query);
/* What was given so far is one part of the rows, and what follows another: for a list of values. The parts come one after the
 * other, and a row that is in two of them comes twice. */
int32_t emperor_where_or(emperor_query *query);

/* Conditions on any field, with an index or without. Those with the same number `any` must follow each other, and one of them
 * must hold; those with another number too. The engine checks them, so a row that does not fit costs no call. */
#define EMPEROR_EQUAL 1
#define EMPEROR_OTHER 2 /* a null is another value than any */
#define EMPEROR_LESS 3
#define EMPEROR_AT_MOST 4
#define EMPEROR_MORE_THAN 5
#define EMPEROR_AT_LEAST 6
#define EMPEROR_HAS 7    /* a text has this one in it, capital or small letters */
#define EMPEROR_STARTS 8 /* or starts with it */
int32_t emperor_match_null(emperor_query *query, uint32_t any, uint32_t field, bool is_null);
int32_t emperor_match_bool(emperor_query *query, uint32_t any, uint32_t field, uint32_t operation, bool value);
int32_t emperor_match_i32(emperor_query *query, uint32_t any, uint32_t field, uint32_t operation, int32_t value);
int32_t emperor_match_i64(emperor_query *query, uint32_t any, uint32_t field, uint32_t operation, int64_t value);
int32_t emperor_match_text(emperor_query *query, uint32_t any, uint32_t field, uint32_t operation, EMPEROR_BYTES value, uint32_t value_length);

/* Another order than the index has: "total desc, name". All rows that fit are read and sorted before the first one comes.
 * Rows that are the same in it come by id. */
int32_t emperor_query_order(emperor_query *query, EMPEROR_BYTES fields, uint32_t fields_length);
/* Leaves out the first `skip` rows, or groups, and ends after `most`; -1 is all. */
int32_t emperor_query_limit(emperor_query *query, int64_t skip, int64_t most);
/* How many rows fit, whatever the limit is; -1 after an error. Instead of `emperor_query_next`, not after it. */
int64_t emperor_query_count(emperor_query *query);

/* One row for each group that has the same values in these fields; none: all rows are one group. `per` above 1: an i64 is
 * divided by it and rounded down, so 86400000 makes days of milliseconds. Then `emperor_query_next` gives a row of each group. */
int32_t emperor_group_by(emperor_query *query, EMPEROR_BYTES fields, uint32_t fields_length, int64_t per);
/* Before the first group: also add up this field, a number or a bool. Returns the number of the total, or -1. */
int32_t emperor_group_total(emperor_query *query, uint32_t field);
int64_t emperor_group_rows(emperor_query *query); /* of the group that came last */
#define EMPEROR_SUM 0 /* more than an int64_t can have: `emperor_query_next` returns TOO_LARGE */
#define EMPEROR_LOWEST 1
#define EMPEROR_HIGHEST 2
#define EMPEROR_NUMBER 3 /* how many were not null; without any the others are 0 */
int64_t emperor_group_value(emperor_query *query, uint32_t total, uint32_t what);
/* Before the first group: only groups with such a total, and another order than that of the fields. Up to 8 of each; the first
 * order counts most, and groups that are the same in all come by their fields. `total` and `what` are those of `emperor_group_value`.
 * EMPEROR_ROWS stands for the rows of the group, whatever `total` is. `less` is a total whose sum is taken off an EMPEROR_SUM, or -1. */
#define EMPEROR_ROWS 4
int32_t emperor_group_having(emperor_query *query, uint32_t total, uint32_t what, int32_t less, uint32_t op, int64_t value); /* op up to EMPEROR_AT_LEAST */
int32_t emperor_group_order(emperor_query *query, uint32_t total, uint32_t what, int32_t less, bool down);

/* Many rows or groups with one call, which is faster. `out` gets a uint32_t with how many rows there are, one byte that is 0 if these
 * were the last ones, and then the rows as `emperor_get_row` gives them; `fields` is the same as there. Behind each group come its
 * rows and then for each total sum, lowest, highest and number, all as int64_t. Returns how many bytes that is. If it is more than
 * `out_length`, not even the first row had room: nothing was written, and the same call with that much room gives it. -1 for a
 * field that is not there, or after an error, which `emperor_query_next` then returns too. Do not mix it with `emperor_query_next`. */
int32_t emperor_query_rows(emperor_query *query, EMPEROR_BYTES fields, uint32_t fields_length, EMPEROR_OUT out, uint32_t out_length);

#ifdef __cplusplus
}
#endif
#endif
