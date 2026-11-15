package clientversion

import "testing"

func TestOlder(t *testing.T) {
	cases := []struct {
		got, min  string
		older, ok bool
	}{
		{"1.2.3", "1.2.3", false, true},
		{"1.2.2", "1.2.3", true, true},
		{"1.10.0", "1.9.9", false, true},
		{"0.9.9", "1.0.0", true, true},
		{"2.0.0", "1.99.99", false, true},
		{"1.2", "1.2.3", false, false},
		{"1.2.x", "1.2.3", false, false},
		{"1.2.-1", "1.2.3", false, false},
		{"1.2.+1", "1.2.3", false, false},
		{"1.2.3", "bad", false, false},
	}
	for _, c := range cases {
		older, ok := Older(c.got, c.min)
		if older != c.older || ok != c.ok {
			t.Errorf("Older(%q, %q) = %v, %v; want %v, %v", c.got, c.min, older, ok, c.older, c.ok)
		}
	}
}
