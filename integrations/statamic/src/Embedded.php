<?php

namespace EmperorDB\Statamic;

use FFI;
use RuntimeException;

// A dedicated owner per database directory. Use the server for multiple PHP workers.
final class Embedded
{
    private FFI $lib;
    private $db;
    private $table;

    public function __construct(string $library, string $directory, string $name, string $schema)
    {
        if (!str_starts_with($library, '/')) {
            throw new RuntimeException('An absolute EmperorDB library path is required');
        }
        $this->lib = $c = FFI::cdef(<<<'C'
            void *emperor_open(const char *, uint32_t, uint32_t, uint32_t);
            int32_t emperor_status(void *);
            int32_t emperor_close(void *);
            int32_t emperor_commit(void *);
            void *emperor_table_open(void *, const char *, uint32_t, const char *, uint32_t);
            int32_t emperor_table_status(void *);
            void emperor_table_close(void *);
            int32_t emperor_delete_row(void *, int64_t);
            void *emperor_row_new(void *);
            void emperor_row_free(void *);
            int64_t emperor_row_id(void *);
            int32_t emperor_set_i64(void *, uint32_t, int64_t);
            int32_t emperor_set_text(void *, uint32_t, const char *, uint32_t);
            int32_t emperor_get_text(void *, uint32_t, char *, uint32_t);
            int32_t emperor_insert(void *);
            int32_t emperor_update(void *);
            void *emperor_query_new(void *, const char *, uint32_t);
            void emperor_query_free(void *);
            int32_t emperor_where_text(void *, const char *, uint32_t);
            int32_t emperor_query_order(void *, const char *, uint32_t);
            int32_t emperor_query_limit(void *, int64_t, int64_t);
            int32_t emperor_query_next(void *, void *);
            int64_t emperor_query_count(void *);
            C, $library);
        $this->db = $c->emperor_open($directory, strlen($directory), 64, 1);
        try {
            self::check($c->emperor_status($this->db));
            $this->table = $c->emperor_table_open($this->db, $name, strlen($name), $schema, strlen($schema));
            self::check($c->emperor_table_status($this->table));
            self::check($c->emperor_commit($this->db));
        } catch (\Throwable $e) {
            $this->close();
            throw $e;
        }
    }

    private function close(): void
    {
        if ($this->table) $this->lib->emperor_table_close($this->table);
        if ($this->db) $this->lib->emperor_close($this->db);
        $this->table = $this->db = null;
    }

    public function __destruct() { $this->close(); }

    private static function check(int $status): void
    {
        if ($status !== 0) throw new RuntimeException("Embedded EmperorDB status $status");
    }

    public function rows(string $index, string $key, string $order, int $skip, int $limit, bool $idsOnly, bool $count): \Generator
    {
        $c = $this->lib;
        $query = $c->emperor_query_new($this->table, $index, strlen($index));
        $row = $c->emperor_row_new($this->table);
        try {
            if ($index !== '') self::check($c->emperor_where_text($query, $key, strlen($key)));
            if ($count) {
                $n = $c->emperor_query_count($query);
                if ($n < 0) throw new RuntimeException('Cannot count entries');
                yield $n;
                return;
            }
            if ($order !== '') self::check($c->emperor_query_order($query, $order, strlen($order)));
            self::check($c->emperor_query_limit($query, $skip, $limit));
            $buf = FFI::new('char[4096]');
            while (($status = $c->emperor_query_next($query, $row)) === 0) {
                $id = $c->emperor_row_id($row);
                if ($idsOnly) { yield $id => null; continue; }
                $n = $c->emperor_get_text($row, 6, $buf, FFI::sizeof($buf));
                if ($n > FFI::sizeof($buf)) {
                    $buf = FFI::new("char[$n]");
                    $n = $c->emperor_get_text($row, 6, $buf, FFI::sizeof($buf));
                }
                if ($n < 0 || $n > FFI::sizeof($buf)) throw new RuntimeException('Cannot read entry document');
                yield $id => json_decode(FFI::string($buf, $n), true, 512, JSON_THROW_ON_ERROR);
            }
            if ($status !== 1) self::check($status);
        } finally {
            $c->emperor_query_free($query);
            $c->emperor_row_free($row);
        }
    }

    public function save(?int $id, array $values): void
    {
        $c = $this->lib;
        $row = $c->emperor_row_new($this->table);
        try {
            foreach ($values as $i => $value) self::check($c->emperor_set_text($row, $i + 1, $value, strlen($value)));
            if ($id !== null) self::check($c->emperor_set_i64($row, 0, $id));
            self::check($id === null ? $c->emperor_insert($row) : $c->emperor_update($row));
            self::check($c->emperor_commit($this->db));
        } finally {
            $c->emperor_row_free($row);
        }
    }

    public function delete(int $id): void
    {
        self::check($this->lib->emperor_delete_row($this->table, $id));
        self::check($this->lib->emperor_commit($this->db));
    }
}
