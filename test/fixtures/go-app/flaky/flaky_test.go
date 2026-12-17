package flaky

import (
	"os"
	"strconv"
	"strings"
	"testing"
)

func TestAdds(t *testing.T) {
	if 1+1 != 2 {
		t.Fatal("math is broken")
	}
}

// Flips on every run: a counter file outside the process decides.
func TestSlowService(t *testing.T) {
	n := 0
	if b, err := os.ReadFile("../.flip"); err == nil {
		n, _ = strconv.Atoi(strings.TrimSpace(string(b)))
	}
	if err := os.WriteFile("../.flip", []byte(strconv.Itoa(n+1)), 0o644); err != nil {
		t.Fatal(err)
	}
	if n%2 != 0 {
		t.Fatalf("service timed out (call %d)", n)
	}
}

// Plain failure: broken in every order, alone or not.
func TestDividesBug(t *testing.T) {
	if 7/2 != 4 {
		t.Fatalf("7/2 = %d, want 4", 7/2)
	}
}
