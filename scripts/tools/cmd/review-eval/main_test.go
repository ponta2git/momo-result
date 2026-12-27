package main

import (
	"bytes"
	"encoding/json"
	"slices"
	"testing"
)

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
