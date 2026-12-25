package cireport

import (
	"bytes"
	"encoding/xml"
	"fmt"
	"io"
	"strings"
)

// sbt emits one testsuite per file. Vitest wraps all suites in testsuites,
// whose attributes omit skipped. Count leaf cases once, including hook errors.
type junitSuite struct {
	Tests *int `xml:"tests,attr"`
	Cases []struct {
		Failure *struct{} `xml:"failure"`
		Error   *struct{} `xml:"error"`
		Skipped *struct{} `xml:"skipped"`
	} `xml:"testcase"`
}

type testCounts struct{ total, failed, skipped int }

func (c *testCounts) addReport(in io.Reader) error {
	var report struct {
		XMLName xml.Name
		junitSuite
		Suites []junitSuite `xml:"testsuite"`
	}
	decoder := xml.NewDecoder(in)
	if decoder.Decode(&report) != nil || report.XMLName.Space != "" || report.Tests == nil {
		return invalidInput
	}
	// Decode consumes just the first root. Never summarize a truncated stream.
	for {
		token, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if data, ok := token.(xml.CharData); err != nil || !ok || len(bytes.TrimSpace(data)) > 0 {
			return invalidInput
		}
	}
	switch report.XMLName.Local {
	case "testsuite":
		if len(report.Suites) != 0 {
			return invalidInput
		}
		report.Suites = []junitSuite{report.junitSuite}
	case "testsuites":
		if len(report.Cases) != 0 {
			return invalidInput
		}
	default:
		return invalidInput
	}
	before := c.total
	for _, s := range report.Suites {
		if s.Tests == nil || *s.Tests != len(s.Cases) {
			return invalidInput
		}
		c.total += len(s.Cases)
		for _, tc := range s.Cases {
			switch {
			case tc.Failure != nil || tc.Error != nil:
				c.failed++
			case tc.Skipped != nil:
				c.skipped++
			}
		}
	}
	if c.total-before != *report.Tests {
		return invalidInput
	}
	return nil
}

func junit(paths []string, out, errOut io.Writer) int {
	if len(paths) == 0 || strings.HasPrefix(paths[0], "-") {
		return usage("junit", errOut)
	}
	var c testCounts
	for _, path := range paths {
		f, err := regularInput(path)
		if err != nil {
			return failure(errOut, "JUnit report unavailable.")
		}
		err = c.addReport(f)
		f.Close()
		if err != nil {
			return failure(errOut, "Invalid JUnit report.")
		}
	}
	_, err := fmt.Fprintf(out, "Reported tests: %d total, %d passed, %d failed (including errors), %d skipped.\n\n",
		c.total, c.total-c.failed-c.skipped, c.failed, c.skipped)
	if err != nil {
		return failure(errOut, "Cannot write test counts.")
	}
	return 0
}
