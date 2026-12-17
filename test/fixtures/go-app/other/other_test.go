package other

import "testing"

// Another package has its own process: the polluter in store cannot reach it.
func TestCacheCleanInOtherPackage(t *testing.T) {
	var cache []string
	if len(cache) != 0 {
		t.Fatal("not empty")
	}
}
