#!/usr/bin/env python3
"""golden.py <folder>: the reference files of the formats, written from FORMATS.md alone.
Shares no code with either engine."""
import os, struct, sys

def crc32c(data, crc=0):
    crc ^= 0xffffffff
    for byte in data:
        crc ^= byte
        for _ in range(8):
            crc = (crc >> 1) ^ (0x82f63b78 if crc & 1 else 0)
    return crc ^ 0xffffffff

assert crc32c(b"123456789") == 0xe3069283
PAGE, BLOCK = 16384, 4096
META, LEAF, INNER, FREE = 1, 2, 3, 4

def page(number, seq, kind, cells=(), next_free=0, body=b""):
    slots, area, start = b"", b"", PAGE
    for key, value in cells:
        cell = struct.pack("<HH", len(key), len(value)) + key + value
        start -= len(cell)
        area = cell + area
        slots += struct.pack("<H", start)
    rest = struct.pack("<IQBBHHHII", number, seq, kind, 1, len(cells), start, 0, next_free, 0) + (slots or body)
    rest = rest.ljust(PAGE - 4 - len(area), b"\0") + area
    return struct.pack("<I", crc32c(rest)) + rest

def meta(checkpoint, generation, rows, root, pages, free):
    return page(0, checkpoint, META, body=b"ENGPAGES" + struct.pack("<QQQIII", checkpoint, generation, rows, root, pages, free))

def log_header(generation, first):
    rest = (struct.pack("<I", 1) + b"ENGLOG\0\0" + struct.pack("<QQ", generation, first)).ljust(BLOCK - 4, b"\0")
    return struct.pack("<I", crc32c(rest)) + rest

def record(generation, flags, seq, time, op, key, value):
    return transaction(generation, flags, seq, time, [(op, key, value)])

def transaction(generation, flags, seq, time, changes):
    payload = b"".join(struct.pack("<IBBHI", 0, op, 0, len(key), len(value)) + key + value for op, key, value in changes)
    head = struct.pack("<BBHII", 1, 1, flags, len(payload), 0)
    tail = struct.pack("<QQQQ", seq, 0, time, 0) + payload
    return head + struct.pack("<I", crc32c(struct.pack("<Q", generation) + head + tail)) + tail

def group(records):
    data = b"".join(records)
    return data.ljust(-(-len(data) // BLOCK) * BLOCK, b"\0")

def journal(checkpoint, pages):
    entries = b"".join(p[4:8] + p[0:4] for p in pages)
    rest = struct.pack("<I", 1) + b"ENGJRNL\0" + struct.pack("<IIQ", len(pages), 0, checkpoint) + entries
    size = -(-(len(rest) + 4) // PAGE) * PAGE
    rest = rest.ljust(size - 4, b"\0")
    return struct.pack("<I", crc32c(rest)) + rest + b"".join(pages)

def main(folder):
    os.makedirs(folder, exist_ok=True)
    big = bytes(i * 7 & 255 for i in range(4096))
    long_key = bytes(i & 255 for i in range(1024))
    leaf = page(1, 9, LEAF, [(b"a", b""), (b"ab", b"value"), (b"b\0c", big), (long_key, b"x")])
    # The last cell written is the lowest; an inner page starts with an empty key.
    inner = page(2, 0x0102030405060708, INNER, [(b"", struct.pack("<I", 1)), (b"m", struct.pack("<I", 0xfffffffe))])
    free = page(3, 12, FREE, next_free=77)
    head = meta(12, 5, 4, 2, 4, 3)
    records = [group([record(5, 1, 13, 1700000000000001, 1, b"k", b"v"), record(5, 0, 14, 0, 2, b"gone", b"")]),
               group([record(5, 1, 15, 2**63 + 5, 1, long_key, big)])]
    files = {"pages": head + leaf + inner + free, "log": log_header(5, 13) + b"".join(records),
             "log-many": log_header(5, 13) + group([transaction(5, 1, 13, 77, [(1, b"k", b"v"), (2, b"gone", b""), (1, long_key, big)]), record(5, 0, 14, 0, 1, b"z", b"")]),
             "journal": journal(12, [head, leaf, free]),
             # 2,045 entries are the first count whose list needs a second header page.
             "journal-header": journal(3, [struct.pack("<II", i * 3, i) for i in range(2045)])[:2 * PAGE]}
    for name, data in files.items():
        with open(os.path.join(folder, name), "wb") as f:
            f.write(data)
        print(name, len(data), "%08x" % crc32c(data))

main(sys.argv[1])
