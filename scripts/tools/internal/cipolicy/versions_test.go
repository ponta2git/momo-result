package cipolicy

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// Only read the individual version declarations. Missing and ambiguous pins are
// both failures. Never print a line of configuration in the error.
func pin(t *testing.T, file, pattern string) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(root, file))
	if err != nil {
		t.Fatal(err)
	}
	matches := regexp.MustCompile("(?m)"+pattern).FindAllSubmatch(b, -1)
	if len(matches) != 1 {
		t.Fatalf("%s: expected one version matching %s, found %d", file, pattern, len(matches))
	}
	return string(matches[0][1])
}

const release = `(\d+\.\d+\.\d+)`

func mise(t *testing.T, tool string) string {
	t.Helper()
	return pin(t, "mise.toml", `^`+tool+`\s*=\s*"`+release+`"`)
}

func TestBuildVersions(t *testing.T) {
	goVersion, rust := mise(t, "go"), mise(t, "rust")
	for _, module := range []string{"apps/runtime/go.mod", "scripts/tools/go.mod"} {
		expect(t, module, pin(t, module, `^go `+release+`$`), goVersion)
	}
	expect(t, "Go builder", pin(t, "Dockerfile", `^ARG GO_IMAGE=golang:`+release+`-`), goVersion)
	expect(t, "Rust toolchain", pin(t, "rust-toolchain.toml", `^channel\s*=\s*"`+release+`"`), rust)
	expect(t, "Worker builder", pin(t, "apps/processing-worker/Dockerfile", `^ARG RUST_IMAGE=rust:`+release+`-`), rust)

	forkScala := pin(t, "scripts/ci/build-http4s-patch.sh", `HTTP4S_SCALA_VERSION:-`+release+`}`)
	expect(t, "http4s Scala version", pin(t, "scripts/tools/internal/cievidence/provenance.go", `http4sScalaVersion\s*=\s*"`+release+`"`), forkScala)
	java := pin(t, "apps/api/build.sbt", `^\s*"-release:(\d+)"`)
	expect(t, "JDK", pin(t, "Dockerfile", `^ARG JAVA_JDK_IMAGE=eclipse-temurin:(\d+)-jdk-`), java)
	expect(t, "JRE", pin(t, "Dockerfile", `^ARG JAVA_JRE_IMAGE=eclipse-temurin:(\d+)-jre-`), java)
	// The launcher reads each project's sbt version, including the separate http4s fork.
	pin(t, "apps/api/project/build.properties", `^sbt\.version=`+release+`$`)
	pin(t, "Dockerfile", `^RUN SBT_VERSION=.*(project/build\.properties)`)
	pin(t, "Dockerfile", `^ARG SBT_SHA256=([0-9a-f]{64})$`)

	image := regexp.MustCompile(`(?m)^(?:ARG \w+_IMAGE|# syntax)=.*`)
	digest := regexp.MustCompile(`@sha256:[0-9a-f]{64}$`)
	for _, file := range []string{"Dockerfile", "apps/processing-worker/Dockerfile"} {
		b, err := os.ReadFile(filepath.Join(root, file))
		if err != nil {
			t.Fatal(err)
		}
		for _, line := range image.FindAll(b, -1) {
			if !digest.Match(line) {
				t.Errorf("%s: Docker images and syntax frontend require SHA-256 digests", file)
			}
		}
	}
}

func TestIndependentPnpmLocks(t *testing.T) {
	// packageManager in each package.json is covered by scripts/build/distribution.test.mts.
	version := mise(t, "pnpm")
	for _, file := range []string{"pnpm-lock.yaml", "apps/web/pnpm-lock.yaml", "apps/edge/pnpm-lock.yaml"} {
		lock := read[struct {
			Importers map[string]struct {
				Managers map[string]struct{ Specifier, Version string } `yaml:"packageManagerDependencies"`
			}
		}](t, file)
		manager := lock.Importers["."].Managers["pnpm"]
		if manager.Specifier != version || manager.Version != version {
			t.Errorf("%s: expected a local importer locked to pnpm %s", file, version)
		}
	}
}

func TestCISetupVersions(t *testing.T) {
	node := pin(t, "mise.toml", `^node\s*=\s*"(\d+)"`)
	java := pin(t, "apps/api/build.sbt", `^\s*"-release:(\d+)"`)
	trivy := "v" + mise(t, "trivy")
	const pgTag = `\bpostgres:(\d+)\b`
	postgres := pin(t, "scripts/ci/apply-momo-db-migrations.sh", pgTag)
	for _, file := range []string{"scripts/e2e/postgres.mts", "scripts/e2e/worker-smoke-support.mts", "apps/api/src/test/scala/momo/api/integration/IntegrationDb.scala"} {
		expect(t, file+" PostgreSQL major", pin(t, file, pgTag), postgres)
	}

	postgresTag := regexp.MustCompile(`^postgres:` + postgres + `\b`)
	fullSHA := regexp.MustCompile(`^[0-9a-f]{40}$`)
	exactVersion := regexp.MustCompile("^" + release + "$")
	var flyctl string
	for _, file := range actionFiles(t) {
		config := read[struct {
			Jobs map[string]struct {
				Uses     string
				Steps    []step
				Services map[string]struct{ Image string }
			}
			Runs struct{ Steps []step }
		}](t, file)
		steps := config.Runs.Steps
		for _, j := range config.Jobs {
			steps = append(steps, step{Uses: j.Uses})
			steps = append(steps, j.Steps...)
			for name, service := range j.Services {
				if (name == "postgres" || strings.HasPrefix(service.Image, "postgres:")) && !postgresTag.MatchString(service.Image) {
					t.Errorf("%s: expected PostgreSQL major %s", file, postgres)
				}
			}
		}
		for _, s := range steps {
			if s.Uses == "" || strings.HasPrefix(s.Uses, "./") {
				continue
			}
			action, ref, _ := strings.Cut(s.Uses, "@")
			if !fullSHA.MatchString(ref) {
				t.Errorf("%s: external actions and reusable workflows must use full commit SHAs", file)
			}
			require := func(key, want string) {
				if s.With[key] != want {
					t.Errorf("%s: expected %s=%s", file, key, want)
				}
			}
			switch strings.ToLower(action) {
			case "actions/setup-node":
				require("node-version", node)
			case "pnpm/action-setup":
				if _, explicit := s.With["version"]; explicit {
					require("version", mise(t, "pnpm"))
				}
			case "actions/setup-java":
				require("java-version", java)
				require("distribution", "temurin")
			case "actions/setup-go":
				if s.With["go-version"] != "" || !strings.HasSuffix(s.With["go-version-file"], "/go.mod") {
					t.Errorf("%s: setup-go must use the module version", file)
				}
			case "aquasecurity/setup-trivy", "aquasecurity/trivy-action":
				require("version", trivy)
			case "superfly/flyctl-actions/setup-flyctl":
				if flyctl == "" {
					flyctl = s.With["version"]
				}
				if !exactVersion.MatchString(flyctl) || s.With["version"] != flyctl {
					t.Errorf("%s: pin the same flyctl release for deployment and maintenance", file)
				}
			}
		}
	}
}

func actionFiles(t *testing.T) []string {
	t.Helper()
	var files []string
	err := fs.WalkDir(os.DirFS(root), ".github", func(file string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		switch filepath.Ext(file) {
		case ".yaml", ".yml":
			if strings.HasPrefix(file, ".github/workflows/") || strings.HasPrefix(file, ".github/actions/") {
				files = append(files, file)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return files
}
