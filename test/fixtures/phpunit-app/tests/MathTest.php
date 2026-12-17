<?php
declare(strict_types=1);

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

final class MathTest extends TestCase
{
    public function testAddsNumbers(): void
    {
        $this->assertSame(2, 1 + 1);
    }

    #[DataProvider('products')]
    public function testMultipliesNumbers(int $a, int $b, int $expected): void
    {
        $this->assertSame($expected, $a * $b);
    }

    public static function products(): array
    {
        return ['two by three' => [2, 3, 6], 'four by four' => [4, 4, 16]];
    }

    public function testDividesNumbersBug(): void
    {
        $this->assertSame(3, 7 / 2);
    }

    public function testTalksToASlowService(): void
    {
        $f = __DIR__ . '/../.flip';
        $n = is_file($f) ? (int) file_get_contents($f) : 0;
        file_put_contents($f, (string) ($n + 1));
        $this->assertSame(0, $n % 2);
    }
}
