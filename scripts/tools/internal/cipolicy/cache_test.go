package cipolicy

import (
	"slices"
	"strings"
	"testing"
)

func TestImageCacheBoundary(t *testing.T) {
	const writer = ".github/workflows/image-cache.yml"
	seed := read[struct {
		On   struct{ Push struct{ Branches []string } }
		Jobs map[string]job
	}](t, writer)
	if !slices.Equal(seed.On.Push.Branches, []string{"develop"}) || seed.Jobs["select"].If != "github.ref == 'refs/heads/develop'" || seed.Jobs["warm"].Needs != "select" {
		t.Fatal("only the trusted branch can seed the image cache")
	}
	imports := []string{}
	writers := 0
	for _, file := range actionFiles(t) {
		def := read[struct {
			Jobs map[string]job
			Runs struct{ Steps []step }
		}](t, file)
		steps := def.Runs.Steps
		for _, j := range def.Jobs {
			steps = append(steps, j.Steps...)
		}
		for _, s := range steps {
			if !strings.HasPrefix(s.Uses, "docker/build-push-action@") {
				continue
			}
			from := s.With["cache-from"]
			if to := s.With["cache-to"]; to != "" {
				writers++
				if file != writer || s.With["outputs"] != "type=cacheonly" || s.With["push"] != "" || s.With["load"] != "" || !strings.Contains(to, "mode=max,scope=momo-${{ matrix.image }}-v2") {
					t.Errorf("%s: unexpected BuildKit exporter", file)
				}
			} else if from != "" {
				for _, image := range []string{"runtime", "worker", "controlled"} {
					if strings.Contains(from, "type=gha,scope=momo-"+image+"-v2") {
						if s.With["target"] == "e2e-session-fixture" {
							image += "-fixture"
						}
						imports = append(imports, image)
					}
				}
				if !strings.Contains(from, "github.event_name == 'pull_request' && github.run_attempt == 1") {
					t.Errorf("%s: retries and release builds must work without an external cache", file)
				}
			}
		}
	}
	slices.Sort(imports)
	if writers != 1 || !slices.Equal(imports, []string{"controlled", "runtime", "runtime-fixture", "worker"}) {
		t.Fatal("expected one dedicated exporter, a cache per image and Runtime reuse for the session fixture")
	}
}
