<?php
/**
 * Plugin Name: EmperorDB storage for WordPress
 * Description: WordPress database drop-in using the SQLite compatibility plugin and EmperorDB.
 * Version: 0.1.0
 * Requires PHP: 8.2
 * License: MIT
 */

defined('ABSPATH') || exit;

try {
    if (!defined('DB_PATH') || !is_string(DB_PATH) || !str_starts_with(DB_PATH, '/')
        || !in_array(basename(DB_PATH), ['main.emperor', 'main.embedded.emperor'], true) || !is_dir(dirname(DB_PATH))) {
        throw new RuntimeException('Set DB_PATH to the absolute path of main.emperor in the server directory.');
    }
    $folder = realpath(dirname(DB_PATH)) . '/';
    if (str_starts_with($folder, realpath(ABSPATH) . '/')) {
        throw new RuntimeException('Use a database directory outside the WordPress installation.');
    }
    $driver = (defined('WP_PLUGIN_DIR') ? WP_PLUGIN_DIR : WP_CONTENT_DIR . '/plugins') . '/sqlite-database-integration/wp-includes/sqlite/db.php';
    if (!is_file($driver)) {
        throw new RuntimeException('Install SQLite Database Integration in wp-content/plugins.');
    }
    if (!defined('DB_ENGINE')) {
        define('DB_ENGINE', 'sqlite');
    }
    if (!defined('SQLITE_JOURNAL_MODE')) {
        define('SQLITE_JOURNAL_MODE', 'DELETE');
    }
    if (DB_ENGINE !== 'sqlite' || strtoupper(SQLITE_JOURNAL_MODE) !== 'DELETE') {
        throw new RuntimeException('EmperorDB requires the SQLite translator and DELETE journaling.');
    }

    // Register the VFS in SQLite, then verify PDO uses that same SQLite library.
    // Refuse to start if a host would silently fall back to a normal SQLite file.
    $loader = new SQLite3(':memory:');
    $loader->enableExceptions(true);
    if (!$loader->loadExtension('emperor.so')) {
        throw new RuntimeException('Could not load emperor.so from sqlite3.extension_dir.');
    }
    $loader->close();
    $probe = new PDO('sqlite:' . DB_PATH);
    if ($probe->query('PRAGMA emperor_storage')->fetchColumn() !== 'sqlite_main_v1') {
        throw new RuntimeException('The PDO connection did not select EmperorDB.');
    }
    // The driver opens its own PDO connection. Keep the probe alive until
    // then so embedded mode can reuse its open database for this request.
    require_once $driver;
    unset($probe, $loader, $folder);
    if (!isset($GLOBALS['wpdb']) || !$GLOBALS['wpdb']->ready) {
        throw new RuntimeException('WordPress could not open the EmperorDB database.');
    }
} catch (Throwable $e) {
    error_log('EmperorDB: ' . $e->getMessage());
    http_response_code(503);
    if (PHP_SAPI === 'cli') {
        exit(1);
    }
    exit('Database unavailable.');
}
