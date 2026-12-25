import { test } from "node:test";
import assert from "node:assert/strict";
import { scopeOf, touchesDeploy } from "./scope.mjs";

const scope = (...names) => {
  const { site, migrations } = scopeOf(names.map((filename) => ({ filename })));
  return { site, migrations, deploy: touchesDeploy(names) };
};
const none = { site: false, migrations: false, deploy: false };

test("docs and agent config run nothing", () => {
  assert.deepEqual(scope("CLAUDE.md"), none);
  assert.deepEqual(scope("AGENTS.md", "README.md", "docs/maths/design.md", ".claude/settings.json"), none);
});

test("the desktop app and its workflows leave the site alone", () => {
  assert.deepEqual(scope("tools/aderugy-desktop/go.mod", ".github/workflows/aderugy-desktop-ci.yml"), none);
});

test("one site file is enough", () => {
  assert.deepEqual(scope("CLAUDE.md", "src/lib/poker.ts"), { site: true, migrations: false, deploy: true });
  assert.deepEqual(scope("package.json"), { site: true, migrations: false, deploy: true });
});

test("content is the site, Markdown or not", () => {
  assert.equal(scope("content/maths/notation.mdx").deploy, true);
  assert.equal(scope("content/maths/x/03-definition.md").site, true);
});

test("a migration is backed up, without the site checks", () => {
  assert.deepEqual(scope("supabase/migrations/0040_x.sql"), { site: false, migrations: true, deploy: false });
});

test("a file moved out of the site or the migrations still counts", () => {
  const { site, migrations } = scopeOf([
    { filename: "docs/a.md", previous_filename: "src/lib/a.ts" },
    { filename: "docs/b.md", previous_filename: "supabase/migrations/0001_b.sql" },
  ]);
  assert.deepEqual({ site, migrations }, { site: true, migrations: true });
});

test("edge functions, scripts and the checks workflow are checked, not deployed", () => {
  for (const f of ["supabase/functions/_shared/webpush.ts", "scripts/ci/scope.mjs", ".github/workflows/checks.yml"]) {
    assert.deepEqual(scope(f), { site: true, migrations: false, deploy: false });
  }
});

test("an empty or cut-off list runs everything", () => {
  assert.equal(scopeOf([]).site, true);
  const many = scopeOf(Array.from({ length: 300 }, (_, i) => ({ filename: `docs/${i}.md` })));
  assert.deepEqual([many.site, many.migrations], [true, true]);
});
