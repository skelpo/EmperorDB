<?php
require getenv('ROOT').'/sdk/php/src/Database.php';

$db = new EmperorDB\Database('data');
try {
    $settings = $db->bucket('settings');
    $settings->put('cover', 'Night skies');
    $db->commit();
} finally {
    $db->close();
}
