package agent

import "golang.org/x/text/unicode/norm"

func normalizeNFD(s string) string { return norm.NFD.String(s) }
