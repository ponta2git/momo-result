// Command review-eval compares local input packs and checks structured answers.
// The engine owns every calculation, the projection of sending fields and all
// semantic checks. No network requests or source rows are part of this command's output.
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"slices"
)

type pack struct {
	Version      string                     `json:"version"`
	Binding      string                     `json:"binding"`
	Instructions string                     `json:"instructions"`
	Input        map[string]json.RawMessage `json:"input"`
	Schema       json.RawMessage            `json:"schema"`
}

type job struct {
	Op      string          `json:"op"`
	Source  json.RawMessage `json:"source"`
	Binding string          `json:"binding,omitempty"`
	Answer  json.RawMessage `json:"answer,omitempty"`
}

type report struct {
	Prepared *pack           `json:"prepared,omitempty"`
	Changed  []string        `json:"changed,omitempty"`
	Accepted *bool           `json:"accepted,omitempty"`
	Reason   json.RawMessage `json:"reason,omitempty"`
	Reading  json.RawMessage `json:"reading,omitempty"`
}

type runner func(job, any) error

func invoke(engine string) runner {
	return func(j job, out any) error {
		body, err := json.Marshal(j)
		if err != nil || len(body) >= 64<<20 {
			return errors.New("invalid local request or size")
		}
		cmd := exec.Command(engine)
		cmd.Stdin = bytes.NewReader(body)
		cmd.Stderr = io.Discard
		raw, err := cmd.Output()
		if err != nil || json.Unmarshal(raw, out) != nil {
			return errors.New("calculation or validation failed")
		}
		return nil
	}
}

// Compare sections of the engine's canonical wire payload, never the input rows.
// An artifact can change without any outward change in the comparison material.
func differences(a, b *pack) []string {
	keys := map[string]bool{}
	for k := range a.Input {
		keys[k] = true
	}
	for k := range b.Input {
		keys[k] = true
	}
	var changed []string
	for k := range keys {
		if !bytes.Equal(a.Input[k], b.Input[k]) {
			changed = append(changed, "input."+k)
		}
	}
	if a.Instructions != b.Instructions {
		changed = append(changed, "instructions")
	}
	if !bytes.Equal(a.Schema, b.Schema) {
		changed = append(changed, "schema")
	}
	if a.Version != b.Version {
		changed = append(changed, "version")
	}
	if a.Binding != b.Binding {
		changed = append(changed, "binding")
	}
	slices.Sort(changed)
	return changed
}

func evaluate(run runner, source, other, record json.RawMessage) (report, error) {
	if len(record) != 0 {
		var saved struct {
			Binding string          `json:"binding"`
			Answer  json.RawMessage `json:"answer"`
		}
		if json.Unmarshal(record, &saved) != nil || saved.Binding == "" || len(saved.Answer) == 0 {
			return report{}, errors.New("answer requires its original binding")
		}
		var result report
		if err := run(job{Op: "validate", Source: source, Binding: saved.Binding, Answer: saved.Answer}, &result); err != nil {
			return report{}, err
		}
		if result.Accepted == nil || (*result.Accepted && len(result.Reading) == 0) || (!*result.Accepted && len(result.Reason) == 0) {
			return report{}, errors.New("missing validation result")
		}
		return result, nil
	}
	prepare := func(data json.RawMessage) (*pack, error) {
		var p pack
		if err := run(job{Op: "prepare", Source: data}, &p); err != nil {
			return nil, err
		}
		if p.Binding == "" || p.Version == "" || len(p.Schema) == 0 || len(p.Input) == 0 || p.Instructions == "" {
			return nil, errors.New("incomplete material")
		}
		return &p, nil
	}
	p, err := prepare(source)
	if err != nil {
		return report{}, err
	}
	r := report{Prepared: p}
	if len(other) != 0 {
		baseline, err := prepare(other)
		if err != nil {
			return report{}, err
		}
		r.Changed = differences(baseline, p)
	}
	return r, nil
}

func execute() error {
	source := flag.String("source", "", "local source JSON")
	engine := flag.String("engine", "", "path to the built insight example")
	compare := flag.String("compare", "", "optional baseline source JSON")
	answer := flag.String("answer", "", "saved {binding,answer} JSON for validation")
	flag.Parse()
	if *source == "" || *engine == "" || (*answer != "" && *compare != "") || flag.NArg() != 0 {
		return errors.New("provide -engine and -source with at most one of -compare and -answer")
	}
	var files [3]json.RawMessage
	for i, path := range []string{*source, *compare, *answer} {
		if path != "" {
			data, err := os.ReadFile(path)
			if err != nil || !json.Valid(data) {
				return errors.New("cannot read local JSON input")
			}
			files[i] = data
		}
	}
	result, err := evaluate(invoke(*engine), files[0], files[1], files[2])
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(result)
}

func main() {
	if err := execute(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
