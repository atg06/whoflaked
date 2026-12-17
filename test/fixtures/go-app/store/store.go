package store

// Cache is process-wide state: tests that fill it leak into later ones.
var Cache []string
