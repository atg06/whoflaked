package store

import "testing"

func TestCacheStartsEmpty(t *testing.T) {
	if len(Cache) != 0 {
		t.Fatalf("cache not empty: %v", Cache)
	}
}

func TestStoresItem(t *testing.T) {
	Cache = append(Cache, "item")
	if len(Cache) != 1 || Cache[0] != "item" {
		t.Fatal("item missing")
	}
}

func TestReportsSizeZeroOnBoot(t *testing.T) {
	if len(Cache) != 0 {
		t.Fatalf("size %d, want 0", len(Cache))
	}
}

func TestSubtestsAreFine(t *testing.T) {
	for _, n := range []int{1, 2} {
		n := n
		t.Run("n", func(t *testing.T) {
			if n < 1 {
				t.Fatal("bad")
			}
		})
	}
}
