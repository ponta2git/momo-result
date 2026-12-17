package cireport

import (
	"path/filepath"
	"strings"
	"testing"
)

const sbtSuite = `<testsuite tests="2" errors="0" failures="1" skipped="0">
  <testcase name="private-name"><system-out>private-output</system-out></testcase>
  <testcase><failure>private-error</failure><failure/></testcase>
</testsuite>`

func TestJUnitAggregatesCasesOnly(t *testing.T) {
	dir := t.TempDir()
	sbt, vitest := filepath.Join(dir, "sbt.xml"), filepath.Join(dir, "vitest.xml")
	put(t, sbt, sbtSuite)
	put(t, vitest, `<?xml version="1.0"?>
<testsuites tests="4" failures="1" errors="1">
`+sbtSuite+`
  <testsuite tests="1" skipped="1"><testcase><skipped/></testcase></testsuite>
  <testsuite tests="1" errors="1"><testcase><error>private-error</error></testcase></testsuite>
</testsuites>
`)
	code, out, stderr := invoke("junit", []string{sbt, vitest}, "")
	if code != 0 || stderr != "" || out != "Reported tests: 6 total, 2 passed, 3 failed (including errors), 1 skipped.\n\n" {
		t.Fatal("expected aggregate counts only")
	}
}

func TestJUnitRejectsMissingOrInvalidInputWithoutPartialResults(t *testing.T) {
	dir := t.TempDir()
	first, next := filepath.Join(dir, "first.xml"), filepath.Join(dir, "private-path.xml")
	put(t, first, sbtSuite)
	for _, invalid := range []string{
		"", "<private-malformed", sbtSuite + sbtSuite, sbtSuite + "private-suffix",
		`<testsuite/>`, `<testsuite tests="1"/>`, `<testsuite tests="0" xmlns="private"/>`,
		`<testsuites tests="0">` + sbtSuite + `</testsuites>`, `<private-root tests="0"/>`,
	} {
		if invalid != "" {
			put(t, next, invalid)
		}
		code, out, stderr := invoke("junit", []string{first, next}, "")
		if code != 1 || out != "" || strings.Contains(stderr, "private") {
			t.Fatal("expected no partial counts or raw input")
		}
	}
}
