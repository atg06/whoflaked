<?php
// A stand-in for vendor/autoload.php of PHPUnit 10+: just enough of its event
// API to drive src/runners/phpunit-runner.php without installing PHPUnit.
// Application::run() records what it was called with and replays a scripted run.
namespace PHPUnit\Event {
    interface Subscriber {}
    final class Facade {
        private static ?Facade $i = null;
        /** @var list<Subscriber> */
        public array $subs = [];
        public static function instance(): self { return self::$i ??= new self(); }
        public function registerSubscriber(Subscriber $s): void { $this->subs[] = $s; }
        public function dispatch(object $event): void {
            $iface = get_class($event) . 'Subscriber';
            foreach ($this->subs as $s) { if ($s instanceof $iface) { $s->notify($event); } }
        }
    }
}
namespace PHPUnit\Event\Code {
    final class Throwable_ { public function __construct(private string $cls, private string $msg) {} public function message(): string { return $this->msg; } public function className(): string { return $this->cls; } }
    final class DataFromDataProvider { public function __construct(private string|int $n) {} public function dataSetName(): string|int { return $this->n; } }
    final class TestData { public function __construct(private string|int|null $n) {} public function hasDataFromDataProvider(): bool { return $this->n !== null; } public function dataFromDataProvider(): DataFromDataProvider { return new DataFromDataProvider($this->n); } }
    final class TestMethod {
        public function __construct(private string $c, private string $m, private string $f, private string|int|null $set = null) {}
        public function className(): string { return $this->c; }
        public function methodName(): string { return $this->m; }
        public function file(): string { return $this->f; }
        public function name(): string { return $this->m; }
        public function testData(): TestData { return new TestData($this->set); }
    }
}
namespace PHPUnit\Event\Test {
    use PHPUnit\Event\Subscriber;
    use PHPUnit\Event\Code\{TestMethod, Throwable_};
    class Ev { public function __construct(private TestMethod $t) {} public function test(): TestMethod { return $this->t; } }
    interface PreparedSubscriber extends Subscriber { public function notify(Prepared $e): void; }
    interface PassedSubscriber extends Subscriber { public function notify(Passed $e): void; }
    interface FailedSubscriber extends Subscriber { public function notify(Failed $e): void; }
    interface ErroredSubscriber extends Subscriber { public function notify(Errored $e): void; }
    interface SkippedSubscriber extends Subscriber { public function notify(Skipped $e): void; }
    interface MarkedIncompleteSubscriber extends Subscriber { public function notify(MarkedIncomplete $e): void; }
    interface FinishedSubscriber extends Subscriber { public function notify(Finished $e): void; }
    interface BeforeFirstTestMethodErroredSubscriber extends Subscriber { public function notify(BeforeFirstTestMethodErrored $e): void; }
    final class Prepared extends Ev {}
    final class Passed extends Ev {}
    final class Skipped extends Ev {}
    final class MarkedIncomplete extends Ev {}
    final class Finished extends Ev {}
    final class Failed extends Ev {
        public function __construct(TestMethod $t, private Throwable_ $th, private ?array $cmp = null) { parent::__construct($t); }
        public function throwable(): Throwable_ { return $this->th; }
        public function hasComparisonFailure(): bool { return $this->cmp !== null; }
        public function comparisonFailure(): object { return new class($this->cmp) { public function __construct(private array $c) {} public function expected(): string { return $this->c[0]; } public function actual(): string { return $this->c[1]; } }; }
    }
    final class Errored extends Ev {
        public function __construct(TestMethod $t, private Throwable_ $th) { parent::__construct($t); }
        public function throwable(): Throwable_ { return $this->th; }
    }
    final class BeforeFirstTestMethodErrored {
        public function __construct(private string $c, private Throwable_ $th) {}
        public function testClassName(): string { return $this->c; }
        public function throwable(): Throwable_ { return $this->th; }
    }
}
namespace PHPUnit\Event\TestRunner {
    interface ExecutionFinishedSubscriber extends \PHPUnit\Event\Subscriber { public function notify(ExecutionFinished $e): void; }
    final class ExecutionFinished {}
}
namespace PHPUnit\TextUI {
    use PHPUnit\Event\{Facade, Test, TestRunner};
    use PHPUnit\Event\Code\{TestMethod, Throwable_};
    final class Application {
        public function run(array $argv): int {
            if (in_array('--version', $argv, true)) { echo "PHPUnit 10.5.99 by Sebastian Bergmann and contributors.\n"; return 0; }
            if (in_array('--help', $argv, true)) { echo "  --no-progress  --do-not-cache-result  --no-coverage  --random-order-seed <N>\n"; return 0; }
            $rec = ['argv' => array_slice($argv, 1), 'config' => null];
            $i = array_search('--configuration', $argv, true);
            if ($i !== false && is_file($argv[$i + 1])) { $rec['config'] = file_get_contents($argv[$i + 1]); $rec['configName'] = basename($argv[$i + 1]); $rec['configPath'] = $argv[$i + 1]; }
            if (getenv('STUB_RECORD')) { file_put_contents(getenv('STUB_RECORD'), json_encode($rec)); }
            if (getenv('STUB_SLEEP')) { sleep((int) getenv('STUB_SLEEP')); }
            $f = Facade::instance();
            $m = fn(string $m, string|int|null $set = null) => new TestMethod('Acme\\StubTest', $m, '/proj/tests/StubTest.php', $set);
            $run = function (TestMethod $t, ?object $outcome) use ($f) {
                $f->dispatch(new Test\Prepared($t));
                if ($outcome) { $f->dispatch($outcome); }
                $f->dispatch(new Test\Finished($t));
            };
            $t = $m('testPass'); $run($t, new Test\Passed($t));
            $t = $m('testFail'); $run($t, new Test\Failed($t, new Throwable_('X', "Failed asserting that 3.5 is identical to 3.\nsecond line"), ['3', '3.5']));
            $t = $m('testBoom'); $run($t, new Test\Errored($t, new Throwable_('App\\Exceptions\\BoomException', 'boom')));
            $t = $m('testSkip'); $run($t, new Test\Skipped($t));
            $t = $m('testData', 'two by three'); $run($t, new Test\Passed($t));
            $t = $m('testData', 2); $run($t, new Test\Passed($t));
            $f->dispatch(new Test\BeforeFirstTestMethodErrored('Acme\\Missing', new Throwable_('LogicException', 'cannot connect')));
            $f->dispatch(new TestRunner\ExecutionFinished());
            return 1;
        }
    }
}
