<?php
// Only loaded by the temporary WordPress site created by bench.py.
$backend = getenv('WP_BENCH_DB');
$root = dirname(__DIR__);
define('DB_NAME', 'app');
define('DB_USER', 'root');
define('DB_PASSWORD', '');
define('DB_HOST', $backend === 'mysql' ? "localhost:$root/m.sock" : '127.0.0.1:1');
define('DB_CHARSET', 'utf8mb4');
define('DB_COLLATE', '');
if ($backend !== 'mysql') {
    define('DB_PATH', $backend === 'emperor' ? "$root/data/main.emperor" : ($backend === 'embedded' ? "$root/embedded/main.embedded.emperor" : "$root/plain/main.sqlite"));
    define('SQLITE_JOURNAL_MODE', 'DELETE');
}
define('DISABLE_WP_CRON', true);
define('WP_HTTP_BLOCK_EXTERNAL', true);
define('AUTOMATIC_UPDATER_DISABLED', true);
$table_prefix = 'wp_';
defined('ABSPATH') || define('ABSPATH', __DIR__ . '/');
require_once ABSPATH . 'wp-settings.php';
