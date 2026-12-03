<?php
// Посредник для автовыкладки сайта в Telegram. Нужен, если с сервера сайта Telegram недоступен (например, из Yandex Cloud),
// а с обычного хостинга (reg.ru) - доступен. Кладётся на хостинг; сайт отправляет запросы сюда, файл пересылает их в Telegram.
//
// Адрес для сайта (строка AUTOPOST_API_URL в .env): https://ваш-домен/путь/tg-relay.php/СЕКРЕТ
// Пропускает только вашего бота (BOT_ID - число до двоеточия в токене) и только команды публикации.
declare(strict_types=1);

// ====== Настройки: впишите своё ======
const SECRET = 'ЗАМЕНИТЕ_НА_СЛУЧАЙНУЮ_СТРОКУ';   // любые латинские буквы и цифры, не короче 20 символов; тот же секрет - в конце AUTOPOST_API_URL
const BOT_ID = '0000000000';                     // число до двоеточия в токене бота, например 8953868474
// =====================================

const METHODS = ['getMe', 'getChat', 'getChatMember', 'sendPhoto', 'sendMediaGroup', 'sendMessage', 'editMessageText', 'deleteMessage', 'pinChatMessage'];

function out(int $code, array $body): void
{
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($body, JSON_UNESCAPED_UNICODE);
    exit;
}

// Путь после имени файла: /СЕКРЕТ/bot<токен>/<команда>
$path = $_SERVER['PATH_INFO'] ?? '';
if ($path === '') {
    $uri = parse_url($_SERVER['REQUEST_URI'] ?? '', PHP_URL_PATH) ?: '';
    $pos = strpos($uri, basename(__FILE__));
    $path = $pos === false ? '' : substr($uri, $pos + strlen(basename(__FILE__)));
}
if (!preg_match('~^/([A-Za-z0-9_-]{20,})/bot(\d+):([A-Za-z0-9_-]{20,})/([A-Za-z]+)$~', $path, $m)) {
    out(404, ['ok' => false, 'description' => 'Not found']);
}
[, $secret, $botId, $botKey, $method] = $m;
if (SECRET === 'ЗАМЕНИТЕ_НА_СЛУЧАЙНУЮ_СТРОКУ' || strlen(SECRET) < 20 || !hash_equals(SECRET, $secret)) out(403, ['ok' => false, 'description' => 'Forbidden: secret']);
if (!hash_equals(BOT_ID, $botId)) out(403, ['ok' => false, 'description' => 'Forbidden: bot']);
if (!in_array($method, METHODS, true)) out(403, ['ok' => false, 'description' => 'Forbidden: method']);
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') out(405, ['ok' => false, 'description' => 'POST only']);

$upstream = getenv('TG_RELAY_UPSTREAM') ?: 'https://api.telegram.org';   // для проверки посредника в тестах сайта
$ch = curl_init("{$upstream}/bot{$botId}:{$botKey}/{$method}");
// POST включается до передачи данных: иначе libcurl сбрасывает уже заданные поля формы
curl_setopt_array($ch, [CURLOPT_POST => true, CURLOPT_RETURNTRANSFER => true, CURLOPT_CONNECTTIMEOUT => 15, CURLOPT_TIMEOUT => 90]);
$type = $_SERVER['CONTENT_TYPE'] ?? '';
if (stripos($type, 'multipart/form-data') !== false) {
    // Фото: поля формы как есть, файлы - заново файлами (curl сам соберёт multipart)
    $fields = $_POST;
    foreach ($_FILES as $name => $f) {
        if (!is_array($f) || ($f['error'] ?? 1) !== UPLOAD_ERR_OK) out(400, ['ok' => false, 'description' => "Bad Request: file {$name} not uploaded (проверьте upload_max_filesize на хостинге)"]);
        $fields[$name] = new CURLFile($f['tmp_name'], $f['type'] ?: 'image/jpeg', $f['name'] ?: "{$name}.jpg");
    }
    curl_setopt($ch, CURLOPT_POSTFIELDS, $fields);
} else {
    curl_setopt($ch, CURLOPT_POSTFIELDS, file_get_contents('php://input') ?: '{}');
    curl_setopt($ch, CURLOPT_HTTPHEADER, ['Content-Type: application/json']);
}
$resp = curl_exec($ch);
$code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
$err = curl_error($ch);
curl_close($ch);
if ($resp === false) out(502, ['ok' => false, 'description' => "Посредник не смог связаться с Telegram: {$err}"]);
http_response_code($code ?: 502);
header('Content-Type: application/json; charset=utf-8');
echo $resp;
