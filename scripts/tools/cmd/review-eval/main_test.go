package main

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestMain(m *testing.M) {
	// The test engine echoes the exact wire document plus a controlled suffix.
	if suffix, ok := os.LookupEnv("REVIEW_EVAL_TEST_SUFFIX"); ok && len(os.Args) == 1 {
		if _, err := io.Copy(os.Stdout, os.Stdin); err != nil {
			os.Exit(2)
		}
		_, _ = io.WriteString(os.Stdout, suffix)
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func TestLocalFileLimitCountsWhitespaceAndHidesInputErrors(t *testing.T) {
	path := filepath.Join(t.TempDir(), "local-input.json")
	const source = "{} "
	if err := os.WriteFile(path, []byte(source), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := readLocal(path, len(source)+1)
	if err != nil || string(got) != source {
		t.Fatal("valid local input was lost")
	}
	for _, check := range []struct {
		path  string
		limit int
	}{{path, len(source)}, {path, len(source) - 1}, {path + ".missing", documentLimit}} {
		raw, err := readLocal(check.path, check.limit)
		if raw != nil || err == nil || err.Error() != "cannot read local JSON input" {
			t.Fatal("invalid local input must fail without returning its path or content")
		}
	}
}

func TestInvokeBoundsBothWireDocuments(t *testing.T) {
	engine, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	request := job{Op: "prepare", Source: json.RawMessage(`{"name":"A&B"}`)}
	const wire = `{"op":"prepare","source":{"name":"A&B"}}`
	for _, tc := range []struct {
		name    string
		suffix  string
		limit   int
		wantErr string
	}{
		{"just below limit", "", len(wire) + 1, ""},
		{"exact request limit", "", len(wire), "invalid local request or size"},
		{"exact output limit", " ", len(wire) + 1, "calculation or validation failed"},
		{"valid prefix then overflow", "     ", len(wire) + 2, "calculation or validation failed"},
		{"malformed private output", "private", documentLimit, "calculation or validation failed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("REVIEW_EVAL_TEST_SUFFIX", tc.suffix)
			var raw json.RawMessage
			err := invoke(engine, tc.limit)(request, &raw)
			if tc.wantErr == "" {
				if err != nil || string(raw) != wire {
					t.Fatal("expected intact round trip")
				}
			} else if raw != nil || err == nil || err.Error() != tc.wantErr {
				t.Fatal("expected rejection without returning a prefix or disclosing data")
			}
		})
	}
}

func TestOnlyEngineMaterialIsReported(t *testing.T) {
	result, err := evaluate(func(j job, v any) error {
		if j.Op != "prepare" {
			t.Fatal(j.Op)
		}
		data := json.RawMessage("1")
		if bytes.Contains(j.Source, []byte("old")) {
			data = json.RawMessage("2")
		}
		*v.(*pack) = pack{Version: "v", Binding: "a", Schema: json.RawMessage("{}"), Instructions: "i", Input: map[string]json.RawMessage{"summary": json.RawMessage("3"), "opponents": data}}
		return nil
	}, json.RawMessage(`{"private":"new"}`), json.RawMessage(`{"private":"old"}`), nil)
	wire, _ := json.Marshal(result)
	if err != nil || bytes.Contains(wire, []byte("private")) || !slices.Equal(result.Changed, []string{"input.opponents"}) {
		t.Fatalf("unexpected diff %s %v", wire, err)
	}
}

func TestRejectsMissingBindingAndPreservesOriginalForReplay(t *testing.T) {
	run := func(j job, v any) error {
		if j.Op != "validate" || j.Binding != "old" {
			t.Fatal("must not bind a stale answer to the latest pack")
		}
		return json.Unmarshal([]byte(`{"accepted":false,"reason":{"field":"binding","code":"mismatch"}}`), v)
	}
	if _, err := evaluate(run, nil, nil, json.RawMessage(`{"answer":{}}`)); err == nil {
		t.Fatal("unbound response")
	}
	result, err := evaluate(run, nil, nil, json.RawMessage(`{"binding":"old","answer":{}}`))
	if err != nil || result.Accepted == nil || *result.Accepted || result.Reading != nil {
		t.Fatal("invalid decision")
	}
}
