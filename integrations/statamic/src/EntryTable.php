<?php

namespace EmperorDB\Statamic;

use RuntimeException;

// The local 0.3.0 server protocol. A table handle belongs to one connection.
// Keep the field order fixed, the server numbers fields from zero.
final class EntryTable
{
    private const NAME = 'statamic_entries_v1';
    private const SCHEMA = 'id i64, uuid text, channel text, slug text, uri text, origin text, document text; unique uuid; index channel; index slug; index uri; index origin';
    private ?Embedded $native = null;
    private $socket;
    private int $sequence = 0;
    private string $table;

    public function __construct(string $directory, ?string $library = null)
    {
        if (!str_starts_with($directory, '/')) {
            throw new RuntimeException('An absolute EmperorDB directory is required');
        }
        if ($library) {
            $this->native = new Embedded($library, $directory, self::NAME, self::SCHEMA);
            return;
        }
        $this->socket = stream_socket_client('unix://'.$directory.'/socket', $errno, $error, 3);
        if (!$this->socket) {
            throw new RuntimeException("EmperorDB connection failed: $error");
        }
        stream_set_timeout($this->socket, 10);
        if ($this->read(8) !== "EMPEROR\x01") {
            throw new RuntimeException('Unsupported EmperorDB protocol');
        }
        $reply = $this->ask(2, self::short(self::NAME).self::long(self::SCHEMA));
        $this->table = substr($reply, 0, 4);
    }

    private static function short(string $s): string
    {
        return pack('v', strlen($s)).$s;
    }

    private static function long(string $s): string
    {
        return pack('V', strlen($s)).$s;
    }

    private function read(int $length): string
    {
        $data = '';
        while (strlen($data) < $length) {
            $chunk = fread($this->socket, $length - strlen($data));
            if ($chunk === false || $chunk === '') {
                throw new RuntimeException('EmperorDB connection lost, write outcome unknown');
            }
            $data .= $chunk;
        }
        return $data;
    }

    private function ask(int $op, string $payload): string
    {
        if (strlen($payload) + 5 > 134217728) {
            throw new RuntimeException('EmperorDB request too large');
        }
        $message = pack('VVC', strlen($payload) + 5, ++$this->sequence, $op).$payload;
        for ($offset = 0; $offset < strlen($message); $offset += $written) {
            $written = fwrite($this->socket, substr($message, $offset));
            if (!$written) {
                throw new RuntimeException('EmperorDB write interrupted');
            }
        }
        $header = unpack('Vlength/Vsequence/Cstatus', $this->read(9));
        if ($header['sequence'] !== $this->sequence || $header['length'] < 5 || $header['length'] > 134217728) {
            throw new RuntimeException('Invalid EmperorDB response');
        }
        $data = $this->read($header['length'] - 5);
        if ($header['status'] !== 0) {
            throw new RuntimeException("EmperorDB operation $op failed with status ".$header['status']);
        }
        return $data;
    }

    public function rows(string $index = '', string $key = '', string $order = '', int $skip = 0, int $limit = -1, bool $idsOnly = false, bool $count = false): \Generator
    {
        $key = strtolower($key);
        if ($this->native) {
            yield from $this->native->rows($index, $key, $order, $skip, $limit, $idsOnly, $count);
            return;
        }
        // Operation 18, one index prefix and no residual conditions. Return
        // only the id and (when needed) the JSON document.
        $prefix = $this->table.chr($count ? 1 : 0).self::short($index).pack('Vv', 1, $index === '' ? 0 : 1);
        if ($index !== '') $prefix .= "\x04".self::long($key);
        $prefix .= pack('CV', 0, 0);
        if ($count) {
            yield unpack('P', $this->ask(18, $prefix))[1];
            return;
        }
        $fields = $idsOnly ? pack('vC', 1, 0) : pack('vCC', 2, 0, 6);
        do {
            $data = $this->ask(18, $prefix.self::short($order).pack('PP', $skip, $limit).$fields);
            $n = unpack('V', $data)[1];
            $more = ord($data[4]);
            $pos = 5;
            for ($i = 0; $i < $n; ++$i) {
                if (ord($data[$pos++]) !== 1) throw new RuntimeException('Missing entry ID');
                $id = unpack('P', $data, $pos)[1];
                $pos += 8;
                if ($idsOnly) { yield $id => null; continue; }
                if (ord($data[$pos++]) !== 1) throw new RuntimeException('Missing entry document');
                $size = unpack('V', $data, $pos)[1];
                $pos += 4;
                yield $id => json_decode(substr($data, $pos, $size), true, 512, JSON_THROW_ON_ERROR);
                $pos += $size;
            }
            if ($pos !== strlen($data) || ($more && !$n)) throw new RuntimeException('Invalid query response');
            $skip += $n;
            if ($limit >= 0) $limit -= $n;
        } while ($more);
    }

    private function rowId(string $uuid): ?int
    {
        foreach ($this->rows('uuid', $uuid, limit: 1, idsOnly: true) as $id => $doc) {
            return $id;
        }
        return null;
    }

    public function save(array $doc): void
    {
        $id = $this->rowId($doc['id']);
        $fields = [$doc['id'], $doc['collection'], $doc['slug'], $doc['uri'], $doc['origin']];
        $values = array_map(fn ($value) => strtolower((string) $value), $fields);
        $values[] = json_encode($doc, JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE);
        if ($this->native) { $this->native->save($id, $values); return; }
        $row = pack('v', count($values));
        foreach ($values as $i => $value) {
            $row .= pack('vC', $i + 1, 4).self::long($value);
        }
        if ($id === null) {
            $this->ask(3, $this->table.$row);
        } else {
            $this->ask(4, $this->table.pack('P', $id).$row);
        }
    }

    public function delete(string $uuid): void
    {
        if (($id = $this->rowId($uuid)) !== null) {
            if ($this->native) { $this->native->delete($id); return; }
            $this->ask(5, $this->table.pack('P', $id));
        }
    }
}
