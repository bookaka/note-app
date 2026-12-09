package diagnostics

import (
	"strings"
	"testing"
)

func TestAReportNeedsAKnownPlatformAndSomeTextWithinTheLimits(t *testing.T) {
	good := Report{App: "1.0.0", Platform: "android", Text: "App 1.0.0 on android"}
	if err := Validate(good); err != nil {
		t.Fatalf("a good report: %v", err)
	}
	for name, r := range map[string]Report{
		"no platform":      {App: "1", Text: "x"},
		"unknown platform": {App: "1", Platform: "tv", Text: "x"},
		"empty text":       {App: "1", Platform: "web", Text: "  \n "},
		"long text":        {App: "1", Platform: "web", Text: strings.Repeat("é", MaxReportRunes+1)},
		"long app":         {App: strings.Repeat("a", MaxAppRunes+1), Platform: "web", Text: "x"},
	} {
		if Validate(r) == nil {
			t.Errorf("%s must be refused", name)
		}
	}
	if err := Validate(Report{App: "1", Platform: "ios", Text: strings.Repeat("é", MaxReportRunes)}); err != nil {
		t.Errorf("the longest allowed report: %v", err)
	}
}
