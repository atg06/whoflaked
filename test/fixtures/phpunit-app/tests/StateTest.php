<?php
declare(strict_types=1);

use App\State;
use PHPUnit\Framework\TestCase;

final class StateTest extends TestCase
{
    public function testCacheStartsEmpty(): void
    {
        $this->assertCount(0, State::$cache);
    }

    public function testStoresAnItem(): void
    {
        State::$cache[] = 'item';
        $this->assertContains('item', State::$cache);
    }

    public function testReportsSizeZeroOnBoot(): void
    {
        $this->assertCount(0, State::$cache);
    }

    public function testSwitchesLocaleToTr(): void
    {
        State::$locale = 'tr';
        $this->assertSame('tr', State::$locale);
    }

    public function testFormatsWithTheActiveLocale(): void
    {
        $this->assertSame('tr', State::$locale);
    }
}
