package settings

import "testing"

func TestSwitchesLocale(t *testing.T) {
	Locale = "tr"
	if Locale != "tr" {
		t.Fatal("locale not set")
	}
}

func TestFormatsWithActiveLocale(t *testing.T) {
	// Only passes when TestSwitchesLocale ran first.
	if Locale != "tr" {
		t.Fatalf("locale is %q, want tr", Locale)
	}
}
