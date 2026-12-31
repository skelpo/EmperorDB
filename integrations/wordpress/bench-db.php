<?php
// Loaded as wp-content/db.php. Use the same SQLite settings for both paths.
if (getenv('WP_BENCH_DB') === 'mysql') {
    return;
}
if (in_array(getenv('WP_BENCH_DB'), ['emperor', 'embedded'], true)) {
    require __DIR__ . '/emperor.php';
} else {
    define('DB_ENGINE', 'sqlite');
    require __DIR__ . '/plugins/sqlite-database-integration/wp-includes/sqlite/db.php';
}
$connection = $GLOBALS['wpdb']->get_driver()->get_sqlite_pdo();
$connection->exec('PRAGMA synchronous=FULL');
$connection->exec('PRAGMA fullfsync=ON');
unset($connection);
