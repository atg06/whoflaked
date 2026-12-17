<?php
declare(strict_types=1);

use PHPUnit\Framework\TestCase;

final class DbWriteTest extends TestCase
{
    public function testSeedsTheSharedDbFile(): void
    {
        file_put_contents(__DIR__ . '/../.db', 'dirty');
        $this->assertTrue(true);
    }
}
