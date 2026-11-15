// Package clientversion compares app versions of the form 1.2.3 (used by the HTTP version gate and
// the live socket's auth frame).
package clientversion

import (
	"strconv"
	"strings"
)

// Parse reads "major.minor.patch" (each part 0 to 9 digits long, no sign).
func Parse(v string) ([3]int, bool) {
	var out [3]int
	parts := strings.Split(v, ".")
	if len(parts) != 3 {
		return out, false
	}
	for i, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 || len(p) > 9 || strings.HasPrefix(p, "+") {
			return out, false
		}
		out[i] = n
	}
	return out, true
}

// Older reports whether got is older than min. ok is false when either is not a valid version.
func Older(got, min string) (older, ok bool) {
	g, ok1 := Parse(got)
	m, ok2 := Parse(min)
	if !ok1 || !ok2 {
		return false, false
	}
	for i := range g {
		if g[i] != m[i] {
			return g[i] < m[i], true
		}
	}
	return false, true
}
