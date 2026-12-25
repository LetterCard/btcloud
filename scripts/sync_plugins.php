<?php
// 在 GitHub Actions 云端调专业版面板 kaixin 接口，同步插件（含付费）到仓库 data/。
// 你的服务器无需 PHP、无需脚本；面板只需装 kaixin 插件并公网可达。
// 依赖 Secrets: BT_URL、BT_KEY。
$root = dirname(__DIR__);
$btUrl = rtrim(getenv('BT_URL') ?: '', '/');
$btKey = getenv('BT_KEY') ?: '';
if (!$btUrl || !$btKey) {
    fwrite(STDERR, "缺少 BT_URL / BT_KEY（请在 GitHub Actions Secrets 配置）\n"); exit(1);
}
define('BT_URL', $btUrl);
define('BT_KEY', $btKey);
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
foreach (['config', 'logs', 'plugins/package', 'plugins/folder', 'plugins/main', 'plugins/other', 'en/config', 'win/config'] as $d) {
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
$total = count($list['list'] ?? []);
$count = 0;
echo "▶ 开始同步插件：共 {$total} 个\n";
foreach ($list['list'] ?? [] as $p) {
    foreach ($p['versions'] ?? [] as $v) {
        $ver = $v['m_version'] . '.' . $v['version'];
        if (empty($v['download']) && file_exists(get_data_dir($os) . 'plugins/package/' . $p['name'] . '-' . $ver . '.zip')) continue;
        try {
            \app\lib\Plugins::download_plugin($p['name'], $ver, $os);
            file_put_contents(DATA_DIR . 'logs/sync.txt', date('Y-m-d H:i:s') . "\t入库\t{$p['name']}-{$ver}\t{$os}\n", FILE_APPEND);
            $count++;
            echo "✓ [{$count}] {$p['name']}-{$ver}\n";
        } catch (Throwable $e) {
            fwrite(STDERR, "跳过 {$p['name']}: " . $e->getMessage() . "\n");
        }
    }
}
echo "已同步 {$count} 个插件版本\n";
if ($out = getenv('GITHUB_OUTPUT')) file_put_contents($out, "plugin_count={$count}\n", FILE_APPEND);
