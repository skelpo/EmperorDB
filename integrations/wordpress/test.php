<?php
// One process per phase, so the object cache cannot hide a missing write.
function check($ok, $what) {
    if (!$ok || is_wp_error($ok)) {
        throw new RuntimeException($what . (is_wp_error($ok) ? ': ' . $ok->get_error_message() : ''));
    }
}

$step = $argv[1];
$_SERVER['HTTP_HOST'] = '127.0.0.1';
$_SERVER['SERVER_PROTOCOL'] = 'HTTP/1.1';
$_SERVER['REQUEST_URI'] = '/';
$_SERVER['PHP_SELF'] = '/index.php';
if ($step === 'install') {
    define('WP_INSTALLING', true);
}
require getcwd() . '/wp-load.php';
check($wpdb instanceof WP_SQLite_DB, 'Unexpected database driver');
$pdo = $wpdb->get_driver()->get_sqlite_pdo();
check($pdo->query('PRAGMA emperor_storage')->fetchColumn() === 'sqlite_main_v1', 'VFS missing');
check($pdo->query('PRAGMA journal_mode')->fetchColumn() === 'delete', 'Unexpected journal mode');
if ($step === 'install') {
    require_once ABSPATH . 'wp-admin/includes/upgrade.php';
    add_filter('pre_wp_mail', '__return_true');
    add_filter('pre_http_request', fn() => new WP_Error('disabled'));
    $site = wp_install('Emperor test', 'editor', 'editor@example.invalid', false, '', bin2hex(random_bytes(24)));
    check($site['user_id'] === 1, 'Installation failed');
} elseif ($step === 'write') {
    wp_set_current_user(1);
    check(current_user_can('manage_options'), 'Missing user or roles');
    $id = wp_insert_post(['post_title' => 'Draft', 'post_status' => 'draft', 'post_content' => 'Hello'], true);
    check($id, 'Create post');
    check(wp_update_post(['ID' => $id, 'post_title' => 'Grüße 🌍', 'post_status' => 'publish'], true), 'Edit post');
    check(update_post_meta($id, 'payload', ['long' => str_repeat('ä', 11000)]), 'Write metadata');
    check(wp_set_post_terms($id, ['emperor'], 'post_tag'), 'Tag post');
    check(wp_insert_comment(['comment_post_ID' => $id, 'comment_content' => 'A comment',
        'comment_author' => 'Tester', 'comment_approved' => 1]), 'Create comment');
    check(update_option('example_post', $id), 'Write option');
} elseif ($step === 'verify') {
    $id = (int)get_option('example_post');
    check($id && get_post($id)->post_title === 'Grüße 🌍', 'Read post');
    check(get_post_meta($id, 'payload', true) === ['long' => str_repeat('ä', 11000)], 'Read metadata');
    check(count(get_comments(['post_id' => $id])) === 1, 'Read comments');
    check(get_posts(['tag' => 'emperor', 'fields' => 'ids']) === [$id], 'Taxonomy query');
    check($wpdb->query('START TRANSACTION') !== false, 'Begin transaction');
    check($wpdb->update($wpdb->posts, ['post_title' => 'Discard'], ['ID' => $id]), 'Update in transaction');
    check($wpdb->query('ROLLBACK') !== false, 'Rollback');
    check($wpdb->get_var("SELECT post_title FROM $wpdb->posts WHERE ID=$id") === 'Grüße 🌍', 'Rollback lost');
    check($pdo->query('PRAGMA integrity_check')->fetchColumn() === 'ok', 'Integrity check');
    check(file_get_contents(DB_PATH) === "EmperorDB VFS 1\n", 'Marker contains data');
} else {
    throw new RuntimeException('Unexpected test phase');
}
echo "WordPress $wp_version $step passed\n";
