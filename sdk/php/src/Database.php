<?php
declare(strict_types=1);

namespace EmperorDB;

use FFI;

final class Error extends \RuntimeException
{
    public function __construct(int $code) { parent::__construct("EmperorDB status $code", $code); }
}

trait Native
{
    private static function check(int $status): void
    {
        if ($status !== 0) throw new Error($status);
    }

    private static function found(int $status): bool
    {
        if ($status === 1) return false;
        self::check($status);
        return true;
    }

    private static function bytes(callable $read): ?string
    {
        $n = $read(null, 0);
        if ($n === -1) return null;
        if ($n < 0) throw new Error(2);
        if (!$n) return '';
        $out = FFI::new("char[$n]");
        if ($read($out, $n) !== $n) throw new Error(3);
        return FFI::string($out, $n);
    }
}

final class Database
{
    use Native;
    private FFI $c;
    private ?FFI\CData $db = null;
    private array $tables = [];
    private bool $active = false;

    private function __clone() {}

    public function __construct(string $folder, bool $readOnly = false, int $memoryMB = 0)
    {
        $this->c = FFI::cdef(file_get_contents(__DIR__.'/native.h'), getenv('EMPERORDB') ?: throw new \LogicException('Set EMPERORDB'));
        $this->db = $this->c->emperor_open($folder, strlen($folder), $memoryMB, $readOnly ? 2 : 1);
        $status = $this->c->emperor_status($this->db);
        if ($status) {
            $this->c->emperor_close($this->db);
            $this->db = null;
            throw new Error($status);
        }
    }

    private function live(): FFI\CData { return $this->db ?? throw new Error(2); }

    public function close(): void
    {
        if (!$this->db) return;
        if ($this->active) throw new Error(2);
        foreach ($this->tables as $t) $this->c->emperor_table_close($t);
        $status = $this->c->emperor_close($this->db);
        $this->db = null;
        self::check($status);
    }

    public function __destruct()
    {
        try { $this->close(); } catch (Error) { /* Use close() to observe errors. */ }
    }

    public function commit(): void { self::check($this->c->emperor_commit($this->live())); }
    private static function saved(int $status): bool
    {
        if ($status === 11) return false;
        self::check($status);
        return true;
    }
    public function saveStart(): bool { return self::saved($this->c->emperor_save_start($this->live())); }
    public function saveDone(): bool { return self::saved($this->c->emperor_save_done($this->live())); }
    public function checkpoint(): void { self::check($this->c->emperor_checkpoint($this->live())); }
    public function backup(string $path): void { self::check($this->c->emperor_backup($this->live(), $path, strlen($path))); }

    public function transaction(callable $work): mixed
    {
        self::check($this->c->emperor_begin($this->live()));
        $this->active = true;
        try {
            $result = $work($this);
        } catch (\Throwable $e) {
            self::check($this->c->emperor_undo($this->live()));
            throw $e;
        } finally {
            $this->active = false;
        }
        self::check($this->c->emperor_end($this->live()));
        return $result;
    }

    public function bucket(string $name): Bucket
    {
        $id = $this->c->emperor_bucket($this->live(), $name, strlen($name));
        if (!$id) throw new Error($this->c->emperor_status($this->live()) ?: 2);
        return new Bucket($this->c, fn() => $this->live(), $id);
    }

    public function table(string $name, string $schema): Table
    {
        $t = $this->c->emperor_table_open($this->live(), $name, strlen($name), $schema, strlen($schema));
        $status = $this->c->emperor_table_status($t);
        if ($status) {
            $this->c->emperor_table_close($t);
            throw new Error($status);
        }
        $this->tables[] = $t;
        return new Table($this->c, function () use ($t) { $this->live(); return $t; }, $schema);
    }
}

final class Bucket
{
    use Native;
    public function __construct(private FFI $c, private \Closure $db, private int $id) {}
    public function put(string $key, string $value): void
    {
        self::check($this->c->emperor_put(($this->db)(), $this->id, $key, strlen($key), $value, strlen($value)));
    }
    public function get(string $key): ?string
    {
        return self::bytes(fn($p, $n) => $this->c->emperor_get(($this->db)(), $this->id, $key, strlen($key), $p, $n));
    }
    public function delete(string $key): bool
    {
        return self::found($this->c->emperor_delete(($this->db)(), $this->id, $key, strlen($key)));
    }
}

final class Table
{
    use Native;
    private array $fields = [];

    public function __construct(private FFI $c, private \Closure $table, string $schema)
    {
        $columns = explode(';', preg_replace("/'(?:''|[^'])*'/", '', $schema))[0];
        foreach (explode(',', $columns) as $i => $column) {
            [$key, $kind] = preg_split('/[\s=]+/', trim($column));
            $this->fields[$key] = [$i, $kind];
        }
    }

    private function row(callable $fn): mixed
    {
        $r = $this->c->emperor_row_new(($this->table)());
        try { return $fn($r); } finally { $this->c->emperor_row_free($r); }
    }

    private function apply(string $op, array $args, string $kind, mixed $v): void
    {
        if ($v === null) $kind = 'null';
        elseif (is_string($v)) {
            $kind = 'text';
            array_push($args, $v, strlen($v));
        } elseif (is_bool($v)) {
            $kind = 'bool';
            $args[] = $v;
        } elseif (is_int($v) && in_array($kind, ['i32','i64'], true)) {
            if ($kind === 'i32' && ($v < -2147483648 || $v > 2147483647)) throw new Error(8);
            $args[] = $v;
        } else throw new Error(2);
        self::check($this->c->{"emperor_{$op}_{$kind}"}(...$args));
    }

    private function write(array $fields, ?int $id): int
    {
        return $this->row(function ($r) use ($fields, $id) {
            if ($id !== null) self::check($this->c->emperor_set_i64($r, 0, $id));
            foreach ($fields as $key => $v) {
                [$i, $kind] = $this->fields[$key] ?? throw new Error(2);
                if ($id !== null && !$i) throw new Error(2);
                $this->apply('set', [$r, $i], $kind, $v);
            }
            self::check($id === null ? $this->c->emperor_insert($r) : $this->c->emperor_update($r));
            return $id ?? $this->c->emperor_row_id($r);
        });
    }

    private function snapshot($r): array
    {
        $out = [];
        foreach ($this->fields as $key => [$i, $kind]) {
            $out[$key] = $this->c->emperor_is_null($r, $i) ? null : match ($kind) {
                'bool' => $this->c->emperor_get_bool($r, $i),
                'i32' => $this->c->emperor_get_i32($r, $i),
                'i64' => $this->c->emperor_get_i64($r, $i),
                default => self::bytes(fn($p, $n) => $this->c->emperor_get_text($r, $i, $p, $n)),
            };
        }
        return $out;
    }

    public function insert(array $fields): int { return $this->write($fields, null); }
    public function update(int $id, array $fields): void { $this->write($fields, $id); }
    public function delete(int $id): bool { return self::found($this->c->emperor_delete_row(($this->table)(), $id)); }
    public function get(int $id): ?array
    {
        return $this->row(fn($r) => self::found($this->c->emperor_read($r, $id)) ? $this->snapshot($r) : null);
    }

    public function find(string $index = '', mixed ...$equals): array
    {
        $q = $this->c->emperor_query_new(($this->table)(), $index, strlen($index));
        try {
            $cols = explode(',', $index ?: array_key_first($this->fields));
            foreach ($equals as $i => $value) {
                $name = preg_split('/\s+/', trim($cols[$i] ?? throw new Error(2)))[0];
                $this->apply('where', [$q], $this->fields[$name][1] ?? throw new Error(2), $value);
            }
            return $this->row(function ($r) use ($q) {
                $out = [];
                while (self::found($this->c->emperor_query_next($q, $r))) $out[] = $this->snapshot($r);
                return $out;
            });
        } finally { $this->c->emperor_query_free($q); }
    }

    public function buildIndexes(): void
    {
        do {
            $code = $this->c->emperor_table_tidy(($this->table)(), 1000);
        } while ($code === 11);
        self::check($code);
    }

    public function sum(string $field): int
    {
        $q = $this->c->emperor_query_new(($this->table)(), '', 0);
        try {
            self::check($this->c->emperor_group_by($q, '', 0, 1));
            $i = $this->c->emperor_group_total($q, $this->fields[$field][0] ?? throw new Error(2));
            if ($i < 0) throw new Error(2);
            return $this->row(fn($r) => self::found($this->c->emperor_query_next($q, $r))
                ? $this->c->emperor_group_value($q, $i, 0) : 0);
        } finally { $this->c->emperor_query_free($q); }
    }
}
