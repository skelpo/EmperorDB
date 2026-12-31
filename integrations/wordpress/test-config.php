<?php
// Only for the disposable site built by test.sh.
define('DB_NAME', 'wordpress');
define('DB_USER', 'no_mysql');
define('DB_PASSWORD', '');
define('DB_HOST', '127.0.0.1:1');
define('DB_PATH', dirname(__DIR__) . '/data/main.emperor');
define('DB_CHARSET', 'utf8mb4');
define('DB_COLLATE', '');
define('DISABLE_WP_CRON', true);
define('WP_HTTP_BLOCK_EXTERNAL', true);
define('AUTOMATIC_UPDATER_DISABLED', true);
define('WP_DEBUG', true);
$table_prefix = 'wp_';
defined('ABSPATH') || define('ABSPATH', __DIR__ . '/');
require_once ABSPATH . 'wp-settings.php';
