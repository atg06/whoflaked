<?php
declare(strict_types=1);

use PHPUnit\Framework\TestCase;

final class DbReadTest extends TestCase
{
    public function testDbFileIsAbsentOnACleanCheckout(): void
    {
        $this->assertFileDoesNotExist(__DIR__ . '/../.db');
    }
}
