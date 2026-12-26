<?php
// 在 GitHub Actions 云端调专业版面板 kaixin 接口，同步插件（含付费）到仓库 data/。
// 你的服务器无需 PHP、无需脚本；面板只需装 kaixin 插件并公网可达。
// 依赖 Variables: BT_URL；Secrets: BT_KEY。
error_reporting(E_ALL);
ini_set('display_errors', '1');
register_shutdown_function(function () {
    $e = error_get_last();
    if ($e && in_array($e['type'], [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR])) {
        fwrite(STDERR, "PHP 致命错误：{$e['message']} ({$e['file']}:{$e['line']})\n");
    }
});
$root = dirname(__DIR__);
$btUrl = rtrim(getenv('BT_URL') ?: '', '/');
$btKey = getenv('BT_KEY') ?: '';
if (!$btUrl || !$btKey) {
    fwrite(STDERR, "缺少 BT_URL / BT_KEY（BT_URL 填 Variables，BT_KEY 填 Secrets）\n"); exit(1);
}
echo "▶ 已读取配置，连接面板 {$btUrl}\n";
define('BT_URL', $btUrl);
define('BT_KEY', $btKey);
define('DATA_DIR', $root . '/data/');

// 直接复用上游原版类，始终跟随上游实现（含付费下单、解密、去授权）
$tmp = sys_get_temp_dir() . '/btcloud-sync-' . getmypid();
mkdir($tmp, 0755, true);
echo "▶ 拉取上游原版类\n";
function fetch_upstream($c) {
    $urls = [
        "https://raw.githubusercontent.com/flucont/btcloud/main/app/lib/{$c}.php",
        "https://cdn.jsdelivr.net/gh/flucont/btcloud@main/app/lib/{$c}.php",
    ];
    $ctx = stream_context_create(['http' => ['timeout' => 30, 'header' => "User-Agent: btcloud-actions\r\n"]]);
    for ($try = 1; $try <= 4; $try++) {
        $url = $urls[($try - 1) % count($urls)];
        $src = @file_get_contents($url, false, $ctx);
        if ($src && strlen($src) > 100) return $src;
        fwrite(STDERR, "上游 {$c}.php 第 {$try} 次拉取失败（{$url}），重试…\n");
        sleep(min($try, 3));
    }
    return false;
}
foreach (['Btapi', 'Plugins', 'BtPlugins', 'ThirdPlugins'] as $c) {
    $src = fetch_upstream($c);
    if (!$src) { fwrite(STDERR, "拉取上游 {$c}.php 失败（检查网络）\n"); exit(1); }
    file_put_contents("$tmp/{$c}.php", $src);
    require "$tmp/{$c}.php";
}
echo "▶ 上游类加载完成\n";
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
if (($argv[2] ?? '') === 'refresh') {
    echo "▶ 调用面板 kaixin 接口刷新插件清单\n";
    \app\lib\Plugins::refresh_plugin_list($os);
    echo "已刷新插件清单\n";
    exit(0);
}
$chunk = isset($argv[3]) ? (int)$argv[3] : 0;
$chunks = isset($argv[4]) ? (int)$argv[4] : 1;
// 对齐上游 updateall_type：0=仅免费，1=免费+专业版，2=免费+专业版+企业版
$scope = (int)(getenv('UPDATEALL_TYPE') ?: 1);
$list = \app\lib\Plugins::get_plugin_list($os);
$total = count($list['list'] ?? []);
if (!$total) {
    fwrite(STDERR, "插件清单为空（请先运行 refresh 模式，并确认 checkout 到最新 main）\n"); exit(1);
}
$cosFiles = json_decode((string)@file_get_contents(DATA_DIR . 'config/cos_files.json'), true);
$cosSet = array_flip(is_array($cosFiles) ? $cosFiles : []);
$newFiles = [];
$count = 0;
$idx = 0;
$chunkNo = $chunk + 1;
echo "▶ 分片 {$chunkNo}/{$chunks} 开始同步插件：共 {$total} 个（COS 已入库 " . count($cosSet) . " 个）\n";
foreach ($list['list'] ?? [] as $p) {
    $t = (int)($p['type'] ?? 0);
    if (in_array($t, [10, 5])) continue;                       // 第三方插件与内置免费项，与上游一致
    if ($scope === 0 && in_array($t, [8, 12])) continue;        // 仅免费
    if ($scope === 1 && $t === 12) continue;                    // 免费+专业版（排除企业版）
    foreach ($p['versions'] ?? [] as $v) {
        if (($idx++ % $chunks) !== $chunk) continue;
        $ver = $v['m_version'] . '.' . $v['version'];
        $zipName = $p['name'] . '-' . $ver . '.zip';
        if (isset($cosSet[$zipName])) continue;                 // COS 已有，跳过面板下载
        if (empty($v['download']) && file_exists(get_data_dir($os) . 'plugins/package/' . $zipName)) continue;
        try {
            \app\lib\Plugins::download_plugin($p['name'], $ver, $os);
            $count++;
            $newFiles[] = $zipName;
            echo "✓ [{$count}] {$p['name']}-{$ver}\n";
        } catch (Throwable $e) {
            fwrite(STDERR, "跳过 {$p['name']}: " . $e->getMessage() . "\n");
        }
    }
}
file_put_contents(DATA_DIR . 'config/chunk_' . $chunk . '_new.txt', implode("\n", $newFiles) . ($newFiles ? "\n" : ''));
echo "已同步 {$count} 个新插件版本\n";
if ($out = getenv('GITHUB_OUTPUT')) file_put_contents($out, "plugin_count={$count}\n", FILE_APPEND);
