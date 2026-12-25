package cipolicy

import (
	"strings"
	"testing"
)

func TestPinnedAPIPatch(t *testing.T) {
	action := read[struct{ Runs struct{ Steps []step } }](t, ".github/actions/setup-api/action.yml")
	jobs := workflow(t, "api").Jobs
	var dependencies, download, install, pack step
	for _, s := range action.Runs.Steps {
		switch {
		case s.ID == "dependencies":
			dependencies = s
		case strings.HasPrefix(s.Uses, "actions/download-artifact@"):
			download = s
		case strings.Contains(s.Run, "MOMO_HTTP4S_PATCHED_VERSION="):
			install = s
		}
	}
	for _, s := range jobs["http4s-patch"].Steps {
		if s.Env["PATCH_VERSION"] != "" {
			pack = s
		}
	}
	expect(t, "download selector", download.With["artifact-ids"], "${{ inputs.patch-artifact-id }}")
	expect(t, "guarded download", download.If, "inputs.project == 'api'")
	expect(t, "guarded install", install.If, download.If)
	if dependencies.Run == "" || install.Run == "" || pack.Run == "" {
		t.Fatal("missing patch producer or consumer")
	}
	for _, name := range []string{"quality", "test", "external-services"} {
		var setup step
		for _, s := range jobs[name].Steps {
			if s.Uses == "./.github/actions/setup-api" && !s.Optional {
				setup = s
			}
		}
		expect(t, name+" artifact", setup.With["patch-artifact-id"], "${{ needs.http4s-patch.outputs.artifact_id }}")
		expect(t, name+" version", setup.With["patch-version"], "${{ needs.http4s-patch.outputs.version }}")
	}

	dir := t.TempDir()
	run := bashSteps(t, dir, "HOME="+dir+"/consumer", "GITHUB_OUTPUT=paths", "GITHUB_ENV=env", "PATCH_VERSION=1.0.0-SNAPSHOT")

	fork := run(dependencies.Run+"\ncat paths", true, "PROJECT=http4s")
	api := run(": > paths\n"+dependencies.Run+"\ncat paths", true, "PROJECT=api", "PATCH_ID=42")
	if !strings.Contains(fork, "build-http4s-patch.sh") || strings.Contains(fork, "apps/api/") ||
		!strings.Contains(api, "apps/api/build.sbt") || !strings.Contains(api, "apps/api/project/") ||
		!strings.Contains(api, ".http4s-ref") || !strings.Contains(fork, ".http4s-ref") {
		t.Fatal("fork and application sbt caches must follow their respective dependency files")
	}
	for _, id := range []string{"", "0", "42,43"} {
		run(dependencies.Run, false, "PROJECT=api", "PATCH_ID="+id)
	}
	run(dependencies.Run, false, "PROJECT=api", "PATCH_ID=42", "PATCH_VERSION=../other")

	// Exercise the actual package and install scripts with separate Ivy homes.
	run(`
		mkdir http4s-patch
		printf '%040d\n' 1 > .http4s-ref
		cp .http4s-ref http4s-patch/source-sha.txt
		echo "$PATCH_VERSION" > http4s-patch/version.txt
		echo "core server ember-core ember-server" > http4s-patch/modules.txt
		for mod in core server ember-core ember-server; do
			name="http4s-${mod}_3"
			module="$HOME/.ivy2/local/org.http4s/$name/$PATCH_VERSION"
			mkdir -p "$module/ivys" "$module/jars"
			echo "<ivy-module><info revision=\"$PATCH_VERSION\"/></ivy-module>" > "$module/ivys/ivy.xml"
			echo jar > "$module/jars/$name.jar"
		done
	`+pack.Run, true, "HOME="+dir+"/producer")
	expect(t, "installed version", run(install.Run+`
		test -s "$HOME/.ivy2/local/org.http4s/http4s-core_3/$PATCH_VERSION/jars/http4s-core_3.jar"
		cat env
	`, true), "MOMO_HTTP4S_PATCHED_VERSION=1.0.0-SNAPSHOT")

	run("echo changed > http4s-local/version.txt\n"+install.Run, false)
	run("cp http4s-patch/version.txt http4s-local/\n"+install.Run, false, "PATCH_VERSION=1.0.1")
	run("echo mismatch > .http4s-ref\n"+install.Run, false)
	run("cp http4s-local/source-sha.txt .http4s-ref", true)
	for _, file := range []string{"jars/http4s-server_3.jar", "ivys/ivy.xml"} {
		run(`module="http4s-local/org.http4s/http4s-server_3/$PATCH_VERSION"
			: > "$module/$FILE"
		`+install.Run, false, "FILE="+file)
		run(`folder=".ivy2/local/org.http4s/http4s-server_3/$PATCH_VERSION"
			cp "$HOME/$folder/$FILE" "http4s-local/org.http4s/http4s-server_3/$PATCH_VERSION/$FILE"
		`, true, "FILE="+file)
	}
}
