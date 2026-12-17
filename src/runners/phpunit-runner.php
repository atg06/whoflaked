<?php
// whoflaked launcher for PHPUnit (>= 10). Runs PHPUnit in this one process and
// appends one JSON line per finished test, in execution order, to the file
// named by WHOFLAKED_OUT, then {"kind":"end"}.
//
//   WHOFLAKED_AUTOLOAD     absolute path of the project's vendor/autoload.php
//   WHOFLAKED_FILE_ORDER   (optional) JSON file with the absolute test files to
//                          run, in this order. PHPUnit has no option for the
//                          order of files, so the launcher writes a copy of the
//                          project's XML configuration whose <testsuites> lists
//                          exactly those files (next to the original, so that
//                          relative paths keep working) and deletes it at exit.
//   WHOFLAKED_BASE_CONFIG  (optional) the configuration file to copy. Even without
//                          WHOFLAKED_FILE_ORDER the copy is used, because it drops
//                          stopOnFailure and friends.
//   WHOFLAKED_TMP          folder for the copy (whoflaked's own temporary folder)
//
// Every other argument goes to PHPUnit untouched.

$autoload = getenv('WHOFLAKED_AUTOLOAD');
if ($autoload === false || !is_file($autoload)) {
    fwrite(STDERR, "whoflaked: WHOFLAKED_AUTOLOAD does not point to vendor/autoload.php\n");
    exit(2);
}
if (!ini_get('date.timezone')) {
    ini_set('date.timezone', 'UTC');
}
if (!defined('PHPUNIT_COMPOSER_INSTALL')) {
    define('PHPUNIT_COMPOSER_INSTALL', $autoload);
}
$GLOBALS['_composer_autoload_path'] = $autoload;
require $autoload;

if (!class_exists('PHPUnit\TextUI\Application')) {
    fwrite(STDERR, "whoflaked: this PHPUnit has no PHPUnit\\TextUI\\Application; whoflaked needs PHPUnit 10 or newer\n");
    exit(2);
}

final class WhoflakedCollector
{
    private ?string $out;
    /** @var array<string, array{start: int, status: string, error: ?string}> */
    private array $tests = [];
    private bool $ended = false;

    public function __construct()
    {
        $out = getenv('WHOFLAKED_OUT');
        $this->out = $out === false || $out === '' ? null : $out;
    }

    public function write(array $rec): void
    {
        if ($this->out === null) {
            return;
        }
        $flags = JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE | JSON_PARTIAL_OUTPUT_ON_ERROR;
        file_put_contents($this->out, json_encode($rec, $flags) . "\n", FILE_APPEND | LOCK_EX);
    }

    public function end(): void
    {
        if (!$this->ended) {
            $this->ended = true;
            $this->write(['kind' => 'end']);
        }
    }

    /** @return array{0: string, 1: string, 2: string, 3: string} file, class, name, key */
    public static function describe(object $test): array
    {
        $file = method_exists($test, 'file') ? (string) $test->file() : '';
        if (!method_exists($test, 'className') || !method_exists($test, 'methodName')) {
            // PHPT and other non-method tests: the file is the test.
            $name = method_exists($test, 'name') ? (string) $test->name() : basename($file);
            return [$file, '', $name, $file . '::' . $name];
        }
        $class = (string) $test->className();
        $name = (string) $test->methodName();
        try {
            if (method_exists($test, 'testData')) {
                $data = $test->testData();
                if ($data->hasDataFromDataProvider()) {
                    $set = $data->dataFromDataProvider()->dataSetName();
                    $name .= is_int($set) ? ' with data set #' . $set : ' with data set "' . $set . '"';
                }
            }
        } catch (\Throwable) {
            $name = (string) $test->name();
        }
        return [$file, $class, $name, $class . '::' . $name];
    }

    public static function oneLine(?string $text): string
    {
        $text = preg_replace('/\e\[[0-9;]*m/', '', (string) $text) ?? '';
        foreach (preg_split('/\R/', trim($text)) ?: [] as $line) {
            if (trim($line) !== '') {
                return substr(trim($line), 0, 300);
            }
        }
        return '';
    }

    public function prepared(object $test): void
    {
        [, , , $key] = self::describe($test);
        $this->tests[$key] = ['start' => hrtime(true), 'status' => 'passed', 'error' => null];
    }

    /** Worst outcome wins: failed > skipped > passed (a test can fail after it passed, e.g. in tearDown). */
    public function outcome(object $test, string $status, ?string $error): void
    {
        [, , , $key] = self::describe($test);
        $cur = $this->tests[$key] ?? ['start' => hrtime(true), 'status' => 'passed', 'error' => null];
        $rank = ['passed' => 0, 'skipped' => 1, 'failed' => 2];
        if ($rank[$status] >= $rank[$cur['status']]) {
            $cur['status'] = $status;
            $cur['error'] = $error ?? $cur['error'];
        }
        $this->tests[$key] = $cur;
    }

    public function finished(object $test): void
    {
        [$file, $class, $name, $key] = self::describe($test);
        $cur = $this->tests[$key] ?? ['start' => hrtime(true), 'status' => 'passed', 'error' => null];
        unset($this->tests[$key]);
        $rec = [
            'kind' => 'test',
            'file' => $file,
            'names' => $class === '' ? [$name] : [$class, $name],
            'status' => $cur['status'],
            'duration' => (int) round((hrtime(true) - $cur['start']) / 1e6),
        ];
        if ($cur['status'] === 'failed' && $cur['error'] !== null) {
            $rec['error'] = $cur['error'];
        }
        $this->write($rec);
    }

    public function classError(string $class, string $hook, object $event): void
    {
        $file = '';
        try {
            $file = (string) (new \ReflectionClass($class))->getFileName();
        } catch (\Throwable) {
        }
        $this->write(['kind' => 'file-error', 'file' => $file, 'error' => $hook . ' of ' . $class . ' failed: ' . self::throwableText($event, true)]);
    }

    public static function throwableText(object $event, bool $withClass): string
    {
        $t = $event->throwable();
        $msg = self::oneLine((string) $t->message());
        if ($withClass && method_exists($t, 'className')) {
            $cls = (string) $t->className();
            $short = substr(strrchr('\\' . $cls, '\\'), 1);
            $msg = $msg === '' ? $short : $short . ': ' . $msg;
        }
        if (method_exists($event, 'hasComparisonFailure') && $event->hasComparisonFailure()) {
            $c = $event->comparisonFailure();
            $fmt = static fn(string $s): string => strlen($s) > 80 ? substr($s, 0, 77) . '...' : $s;
            $msg .= sprintf(' (expected %s, received %s)', $fmt(self::oneLine($c->expected())), $fmt(self::oneLine($c->actual())));
        }
        return substr($msg, 0, 300);
    }
}

function whoflaked_register(WhoflakedCollector $c): void
{
    $facade = \PHPUnit\Event\Facade::instance();
    $facade->registerSubscriber(new class($c) implements \PHPUnit\Event\Test\PreparedSubscriber {
        public function __construct(private WhoflakedCollector $c) {}
        public function notify(\PHPUnit\Event\Test\Prepared $event): void { $this->c->prepared($event->test()); }
    });
    $facade->registerSubscriber(new class($c) implements \PHPUnit\Event\Test\PassedSubscriber {
        public function __construct(private WhoflakedCollector $c) {}
        public function notify(\PHPUnit\Event\Test\Passed $event): void { $this->c->outcome($event->test(), 'passed', null); }
    });
    $facade->registerSubscriber(new class($c) implements \PHPUnit\Event\Test\FailedSubscriber {
        public function __construct(private WhoflakedCollector $c) {}
        public function notify(\PHPUnit\Event\Test\Failed $event): void { $this->c->outcome($event->test(), 'failed', WhoflakedCollector::throwableText($event, false)); }
    });
    $facade->registerSubscriber(new class($c) implements \PHPUnit\Event\Test\ErroredSubscriber {
        public function __construct(private WhoflakedCollector $c) {}
        public function notify(\PHPUnit\Event\Test\Errored $event): void { $this->c->outcome($event->test(), 'failed', WhoflakedCollector::throwableText($event, true)); }
    });
    $facade->registerSubscriber(new class($c) implements \PHPUnit\Event\Test\SkippedSubscriber {
        public function __construct(private WhoflakedCollector $c) {}
        public function notify(\PHPUnit\Event\Test\Skipped $event): void { $this->c->outcome($event->test(), 'skipped', null); }
    });
    $facade->registerSubscriber(new class($c) implements \PHPUnit\Event\Test\MarkedIncompleteSubscriber {
        public function __construct(private WhoflakedCollector $c) {}
        public function notify(\PHPUnit\Event\Test\MarkedIncomplete $event): void { $this->c->outcome($event->test(), 'skipped', null); }
    });
    $facade->registerSubscriber(new class($c) implements \PHPUnit\Event\Test\FinishedSubscriber {
        public function __construct(private WhoflakedCollector $c) {}
        public function notify(\PHPUnit\Event\Test\Finished $event): void { $this->c->finished($event->test()); }
    });
    // setUpBeforeClass()/tearDownAfterClass() failures end a class without a test event.
    if (interface_exists(\PHPUnit\Event\Test\BeforeFirstTestMethodErroredSubscriber::class)) {
        $facade->registerSubscriber(new class($c) implements \PHPUnit\Event\Test\BeforeFirstTestMethodErroredSubscriber {
            public function __construct(private WhoflakedCollector $c) {}
            public function notify(\PHPUnit\Event\Test\BeforeFirstTestMethodErrored $event): void { $this->c->classError($event->testClassName(), 'setUpBeforeClass', $event); }
        });
    }
    if (interface_exists(\PHPUnit\Event\Test\AfterLastTestMethodErroredSubscriber::class)) {
        $facade->registerSubscriber(new class($c) implements \PHPUnit\Event\Test\AfterLastTestMethodErroredSubscriber {
            public function __construct(private WhoflakedCollector $c) {}
            public function notify(\PHPUnit\Event\Test\AfterLastTestMethodErrored $event): void { $this->c->classError($event->testClassName(), 'tearDownAfterClass', $event); }
        });
    }
    $facade->registerSubscriber(new class($c) implements \PHPUnit\Event\TestRunner\ExecutionFinishedSubscriber {
        public function __construct(private WhoflakedCollector $c) {}
        public function notify(\PHPUnit\Event\TestRunner\ExecutionFinished $event): void { $this->c->end(); }
    });
}

/**
 * Copy of the project's configuration without the settings that stop a run early.
 * With $files, it also runs exactly those files, in this order. Returns its path.
 */
function whoflaked_derive_config(?array $files, ?string $base, string $tmp): string
{
    $dom = new DOMDocument('1.0', 'UTF-8');
    $dom->preserveWhiteSpace = false;
    $dom->formatOutput = true;
    if ($base !== null && $base !== '' && is_file($base)) {
        $dom->load($base);
        $baseDir = dirname((string) realpath($base));
    } else {
        $dom->loadXML('<?xml version="1.0" encoding="UTF-8"?><phpunit/>');
        $baseDir = null;
    }
    $root = $dom->documentElement;
    if ($baseDir !== null) {
        whoflaked_absolutize($root, $baseDir);
    }
    // A run that stops at the first problem would hide every later test.
    foreach (['stopOnDefect', 'stopOnError', 'stopOnFailure', 'stopOnWarning', 'stopOnRisky', 'stopOnDeprecation', 'stopOnNotice', 'stopOnSkipped', 'stopOnIncomplete', 'cacheResult'] as $attr) {
        $root->removeAttribute($attr);
    }
    $root->setAttribute('cacheResult', 'false');
    if ($files !== null) {
        whoflaked_replace_suites($dom, $root, $files);
    }
    $path = rtrim($tmp, '/\\') . DIRECTORY_SEPARATOR . '.whoflaked-' . getmypid() . '.phpunit.xml';
    $dom->save($path);
    // Best effort at a normal exit; after SIGKILL the file stays in whoflaked's own temporary folder, which it removes.
    register_shutdown_function(static function () use ($path): void {
        @unlink($path);
    });
    return $path;
}

function whoflaked_is_absolute(string $p): bool
{
    return $p === '' || $p[0] === '/' || $p[0] === '\\' || (bool) preg_match('~^[A-Za-z]:[\\/]~', $p) || (bool) preg_match('~^[A-Za-z][A-Za-z0-9+.-]*://~', $p);
}

/**
 * The copy is not next to the original, so paths relative to the original's
 * folder must point there explicitly: suite directories/files/excludes,
 * bootstrap, cache and log locations, include paths, the schema.
 */
function whoflaked_absolutize(DOMElement $el, string $dir): void
{
    static $attrs = ['bootstrap', 'cacheDirectory', 'cacheResultFile', 'extensionsDirectory', 'testSuiteLoaderFile', 'baseline', 'outputFile', 'outputDirectory', 'target', 'xsi:noNamespaceSchemaLocation'];
    static $texts = ['directory', 'file', 'exclude', 'includePath'];
    $fix = static fn(string $p): string => whoflaked_is_absolute($p) ? $p : $dir . DIRECTORY_SEPARATOR . $p;
    foreach ($attrs as $a) {
        if ($el->hasAttribute($a)) {
            $el->setAttribute($a, $fix($el->getAttribute($a)));
        }
    }
    $hasElementChild = false;
    foreach ($el->childNodes as $c) {
        if ($c instanceof DOMElement) {
            $hasElementChild = true;
        }
    }
    if (!$hasElementChild && in_array($el->nodeName, $texts, true)) {
        $v = trim($el->textContent);
        if ($v !== '') {
            $el->textContent = $fix($v);
        }
    }
    foreach (iterator_to_array($el->childNodes) as $c) {
        if ($c instanceof DOMElement) {
            whoflaked_absolutize($c, $dir);
        }
    }
}

function whoflaked_replace_suites(DOMDocument $dom, DOMElement $root, array $files): void
{
    $suites = $dom->createElement('testsuites');
    $suite = $dom->createElement('testsuite');
    $suite->setAttribute('name', 'whoflaked');
    foreach ($files as $f) {
        $suite->appendChild($dom->createElement('file', htmlspecialchars((string) $f, ENT_XML1)));
    }
    $suites->appendChild($suite);
    $replaced = false;
    foreach (iterator_to_array($root->childNodes) as $node) {
        if (!($node instanceof DOMElement)) {
            continue;
        }
        if ($node->nodeName === 'testsuites') {
            if (!$replaced) {
                $root->replaceChild($suites, $node);
                $replaced = true;
            } else {
                $root->removeChild($node);
            }
        } elseif ($node->nodeName === 'testsuite') {
            $root->removeChild($node); // PHPUnit 9 style, directly under <phpunit>
        }
    }
    if (!$replaced) {
        $root->insertBefore($suites, $root->firstChild);
    }
}

$argv = $_SERVER['argv'] ?? [__FILE__];
$orderFile = getenv('WHOFLAKED_FILE_ORDER');
$base = getenv('WHOFLAKED_BASE_CONFIG');
$files = null;
if ($orderFile !== false && $orderFile !== '') {
    $files = json_decode((string) file_get_contents($orderFile), true);
    if (!is_array($files)) {
        fwrite(STDERR, "whoflaked: cannot read WHOFLAKED_FILE_ORDER\n");
        exit(2);
    }
}
if ($files !== null || ($base !== false && $base !== '')) {
    $tmp = getenv('WHOFLAKED_TMP') ?: sys_get_temp_dir();
    $argv[] = '--configuration';
    $argv[] = whoflaked_derive_config($files, $base === false ? null : $base, $tmp);
}

$collector = new WhoflakedCollector();
whoflaked_register($collector);
$code = (new \PHPUnit\TextUI\Application())->run($argv);
$collector->end();
exit($code);
