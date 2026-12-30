<?php
// The library, and three small helpers. EMPERORDB says where the library is.
// FFI reads a header without lines that start with #. The numbers behind the EMPEROR_ names are written again below.
$header = file_get_contents(is_file(__DIR__ . "/emperordb.h") ? __DIR__ . "/emperordb.h" : __DIR__ . "/../../include/emperordb.h");
$header = preg_replace(['~/\*.*?\*/~s', '~^#.*$~m', '~^extern "C" \{$|^\}$~m'], '', $header);
$c = FFI::cdef(str_replace(['EMPEROR_BYTES', 'EMPEROR_OUT'], ['const char *', 'char *'], $header), getenv('EMPERORDB'));
const OK = 0, EXISTS = 7, CREATE = 1;

function must(int $status): void { if ($status !== OK) throw new Exception("EmperorDB: status $status"); }
function writeText($row, int $field, string $text): void { global $c; must($c->emperor_set_text($row, $field, $text, strlen($text))); }
function readText($row, int $field): ?string {
  global $c;
  $n = $c->emperor_get_text($row, $field, null, 0);
  if ($n < 1) return $n < 0 ? null : '';
  $out = $c->new("char[$n]");
  $c->emperor_get_text($row, $field, $out, $n);
  return FFI::string($out, $n);
}
