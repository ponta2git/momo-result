package cipolicy

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestPinnedDatabaseCheckout(t *testing.T) {
	action := read[struct{ Runs struct{ Steps []step } }](t, ".github/actions/checkout-momo-db/action.yml")
	steps := action.Runs.Steps
	if len(steps) != 3 {
		t.Fatal("expected pin, checkout and verification steps")
	}
	pin, checkout, verify := steps[0], steps[1], steps[2]
	expect(t, "checkout.ref", checkout.With["ref"], "${{ steps."+pin.ID+".outputs.ref }}")
	expect(t, "verification ref", verify.Env["EXPECTED_REF"], checkout.With["ref"])
	expect(t, "persist credentials", checkout.With["persist-credentials"], "false")

	// Run the action's Bash with a disposable checkout. No network or database is needed.
	dir := t.TempDir()
	run := bashSteps(t, dir)
	resolver, err := filepath.Abs(filepath.Join(root, "scripts/ci/resolve-momo-db-migrations.sh"))
	if err != nil {
		t.Fatal(err)
	}
	run(`
		mkdir -p scripts/ci _deps/momo-db
		cp "$RESOLVER" scripts/ci/
		cd _deps/momo-db
		git init --quiet
		mkdir -p drizzle docs/examples
		echo 'SELECT 1;' > drizzle/0000.sql
		echo '{}' > docs/examples/ocr-completed-v2.json
		git add .
		git -c user.email=fixture@example.invalid -c user.name=Fixture commit -qm baseline
		git rev-parse HEAD > ../../.momo-db-ref
		git sparse-checkout set drizzle
	`, true, "RESOLVER="+resolver)
	out := run(pin.Run+"\ncat pin", true, "GITHUB_OUTPUT=pin")
	ref := "EXPECTED_REF=" + strings.TrimPrefix(out, "ref=")
	run(verify.Run, true, ref, "INCLUDE_OCR_FIXTURE=false")
	run(verify.Run, false, ref, "INCLUDE_OCR_FIXTURE=true")
	run(verify.Run, false, "EXPECTED_REF="+strings.Repeat("0", 40))
	run("git -C _deps/momo-db sparse-checkout set drizzle docs/examples", true)
	run(verify.Run, true, ref, "INCLUDE_OCR_FIXTURE=true")
	run("echo changed > _deps/momo-db/docs/examples/ocr-completed-v2.json", true)
	run(verify.Run, false, ref, "INCLUDE_OCR_FIXTURE=true")
	run("echo changed > _deps/momo-db/drizzle/0000.sql", true)
	run(verify.Run, false, ref, "MOMO_DB_MIGRATIONS_DIR=.")
	for _, invalid := range []string{"main", strings.Repeat("a", 39), strings.Repeat("a", 20) + "\n" + strings.Repeat("a", 20)} {
		run("printf '%s\\n' \"$INVALID\" > .momo-db-ref\n"+pin.Run, false, "INVALID="+invalid, "GITHUB_OUTPUT=pin")
	}
}
