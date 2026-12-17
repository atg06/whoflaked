<?php
// Like many real suites: reset the "database" once before every run.
require __DIR__ . '/../vendor/autoload.php';
@unlink(__DIR__ . '/../.db');
