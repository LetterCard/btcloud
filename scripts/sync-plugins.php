<?php
// 从专业版面板拉取插件（含付费插件）到仓库 data/，并推送到 GitHub。
// 用法：把 scripts/sync.env.example 复制为 scripts/sync.env 填好，然后 php scripts/sync-plugins.php
$root = dirname(__DIR__);
$env = parse_ini_file($root . '/scripts/sync.env') ?: [];
if (empty($env['BT_URL']) || empty($env['BT_KEY'])) {
    fwrite(STDERR, "请先复制 scripts/sync.env.example 为 scripts/sync.env 并填写 BT_URL、BT_KEY\n"); exit(1);
}
define('BT_URL', rtrim($env['BT_URL'], '/'));
define('BT_KEY', $env['BT_KEY']);
define('DATA_DIR', $root . '/data/');

// 直接复用上游原版类，始终跟随上游实现（含付费下单、解密、去授权）
$tmp = sys_get_temp_dir() . '/btcloud-sync-' . getmypid();
mkdir($tmp, 0755, true);
foreach (['Btapi', 'Plugins', 'BtPlugins', 'ThirdPlugins'] as $c) {
    $src = file_get_contents("https://raw.githubusercontent.com/flucont/btcloud/main/app/lib/{$c}.php");
    if (!$src) { fwrite(STDERR, "拉取上游 {$c}.php 失败\n"); exit(1); }
    file_put_contents("$tmp/{$c}.php", $src);
    require "$tmp/{$c}.php";
}
foreach (['config', 'plugins/package', 'plugins/folder', 'plugins/main', 'plugins/other', 'en/config', 'win/config'] as $d) {
    is_dir(DATA_DIR . $d) || mkdir(DATA_DIR . $d, 0755, true);
}
function config_get($k, $default = null) {
    return ['bt_url' => BT_URL, 'bt_key' => BT_KEY, 'bt_type' => 0, 'wbt_type' => 0, 'enbt_type' => 0][$k] ?? $default;
}
function get_data_dir($os = 'Linux') {
    if ($os == 'en') return DATA_DIR . 'en/';
    if ($os == 'Windows') return DATA_DIR . 'win/';
    return DATA_DIR;
}
function deleteDir($dir) {
    if (!is_dir($dir)) return false;
    foreach (array_diff(scandir($dir), ['.', '..']) as $f) {
        is_dir("$dir/$f") ? deleteDir("$dir/$f") : unlink("$dir/$f");
    }
    return rmdir($dir);
}
function app() { return new class { public function getRuntimePath() { return sys_get_temp_dir() . '/'; } }; }

$os = $argv[1] ?? 'Linux';
\app\lib\Plugins::refresh_plugin_list($os);
$list = \app\lib\Plugins::get_plugin_list($os);
$count = 0;
foreach ($list['list'] ?? [] as $p) {
    foreach ($p['versions'] ?? [] as $v) {
        try {
            \app\lib\Plugins::download_plugin($p['name'], $v['m_version'] . '.' . $v['version'], $os);
            $count++;
        } catch (Throwable $e) {
            fwrite(STDERR, "跳过 {$p['name']}: " . $e->getMessage() . "\n");
        }
    }
}
echo "synced {$count} plugin versions\n";

chdir($root);
exec('git add data/ && (git diff --cached --quiet || git commit -m "sync plugins") && git push', $out, $rc);
echo implode("\n", $out) . "\n";
