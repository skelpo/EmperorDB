<?php
// Run from the temporary WordPress root. One PHP process per phase and backend.
function ensure($ok, $what) {
    if (!$ok || is_wp_error($ok)) {
        throw new RuntimeException($what . (is_wp_error($ok) ? ': ' . $ok->get_error_message() : ''));
    }
}

[$script, $step, $posts, $round, $samples] = $argv;
$db = getenv('WP_BENCH_DB');
$_SERVER['HTTP_HOST'] = '127.0.0.1';
$_SERVER['SERVER_PROTOCOL'] = 'HTTP/1.1';
$_SERVER['REQUEST_URI'] = '/';
$_SERVER['PHP_SELF'] = '/index.php';
if ($step === 'install') {
    define('WP_INSTALLING', true);
}
require getcwd() . '/wp-load.php';
add_filter('pre_wp_mail', '__return_true');
add_filter('pre_http_request', fn() => new WP_Error('disabled'));
ensure(($wpdb instanceof WP_SQLite_DB) === ($db !== 'mysql'), 'Wrong driver');
if ($db !== 'mysql') {
    $pdo = $wpdb->get_driver()->get_sqlite_pdo();
    $vfs = $pdo->query('PRAGMA emperor_storage')->fetchColumn();
    ensure($vfs === (in_array($db, ['emperor', 'embedded'], true) ? 'sqlite_main_v1' : false), 'Wrong storage');
    foreach (['journal_mode' => 'delete', 'synchronous' => 2, 'fullfsync' => 1] as $setting => $expected) {
        ensure($pdo->query("PRAGMA $setting")->fetchColumn() == $expected, $setting);
    }
    $version = $pdo->getAttribute(PDO::ATTR_SERVER_VERSION);
} else {
    ensure($wpdb->get_var("SELECT @@innodb_flush_log_at_trx_commit") == 1, 'MySQL commit mode');
    $version = $wpdb->get_var("SELECT VERSION()");
}
if ($step === 'install') {
    require_once ABSPATH . 'wp-admin/includes/upgrade.php';
    $site = wp_install('Bench', 'editor', 'editor@example.invalid', false, '', bin2hex(random_bytes(24)));
    ensure($site['user_id'] === 1, 'Install');
    wp_set_current_user(1);
    ensure($wpdb->query('START TRANSACTION') !== false, 'Begin');
    for ($i = 0; $i < $posts; ++$i) {
        $id = 101 + $i;
        $actual = wp_insert_post(['import_id' => $id, 'post_status' => 'publish',
            'post_title' => "Post $id", 'post_name' => "post-$id", 'post_date' => '2025-01-02 12:00:00',
            'post_content' => str_repeat('Sample content. ', 80)], true);
        ensure($actual === $id, "Seed $id");
        ensure(add_post_meta($id, 'counter', '0'), 'Seed metadata');
    }
    ensure($wpdb->query('COMMIT') !== false, 'Commit');
    echo json_encode(['wp' => $wp_version, 'php' => PHP_VERSION, 'sql' => $version]);
    exit;
}
wp_set_current_user(1);
$edit = 100 + $posts;
if ($step === 'verify') {
    $last = $round * $samples;
    ensure(get_post_meta($edit, 'counter', true) === (string)$last, 'Read back metadata');
    ensure(get_post($edit)->post_title === "Edited $last", 'Read back post');
    ensure(count(wp_get_post_revisions($edit)) >= $last, 'Read back revisions');
    if ($db !== 'mysql') {
        ensure($pdo->query('PRAGMA integrity_check')->fetchColumn() === 'ok', 'Integrity');
    }
    echo 'true';
    exit;
}
function counts() {
    global $db, $pdo;
    return in_array($db, ['emperor', 'embedded'], true) ? explode(',', $pdo->query('PRAGMA emperor_counts')->fetchColumn()) : [0, 0];
}
$result = [];
foreach (['get_post', 'get_posts', 'update_post_meta', 'wp_update_post'] as $op) {
    for ($i = -3; $i < $samples; ++$i) {
        $n = $round * $samples + $i + 1;
        $id = 101 + (abs($n) * 37) % ($posts - 1);
        $offset = (abs($n) * 13) % ($posts - 10);
        $value = $i < 0 ? "warm-$round-$i" : (string)$n;
        wp_cache_flush();
        [$calls, $writes] = counts();
        $queries = $wpdb->num_queries;
        $start = hrtime(true);
        $out = match ($op) {
            'get_post' => get_post($id),
            'get_posts' => get_posts(['numberposts' => 10, 'orderby' => 'ID', 'order' => 'ASC',
                                      'offset' => $offset, 'post__not_in' => [1]]),
            'update_post_meta' => update_post_meta($edit, 'counter', $value),
            'wp_update_post' => wp_update_post(['ID' => $edit, 'post_title' => "Edited $value"], true),
        };
        $ms = (hrtime(true) - $start) / 1e6;
        $queries = $wpdb->num_queries - $queries;
        [$endCalls, $endWrites] = counts();
        ensure(match ($op) {
            'get_post' => $out && $out->post_title === "Post $id",
            'get_posts' => array_column($out, 'ID') === range(101 + $offset, 110 + $offset),
            'update_post_meta' => $out === true,
            'wp_update_post' => $out === $edit,
        }, $op);
        if ($i >= 0) {
            $result[$op][] = [$ms, $queries, $endCalls - $calls, $endWrites - $writes];
        }
    }
}
echo json_encode($result, JSON_THROW_ON_ERROR);
