#!/usr/bin/env node
// What a change touches, so that CI and Vercel only work when they have to.
//
//   node scripts/ci/scope.mjs <head sha>    for .github/workflows/checks.yml: writes
//                                           site=… and migrations=… to $GITHUB_OUTPUT
//   node scripts/ci/scope.mjs vercel        Vercel's ignoreCommand (vercel.json):
//                                           exit 0 skips the build, 1 builds
//
// Any doubt (error, list too long, unknown commit) means "run everything".

import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// GitHub's compare API lists at most this many files.
const MAX_FILES = 300;

/** Files the site's build, typecheck, lint and tests never read. */
const NOT_SITE = [
  /^(?!content\/|src\/|public\/).*\.md$/,
  /^docs\//,
  /^\.claude\//,
  /^tools\/aderugy-desktop\//,
  /^supabase\/(migrations|tests)\//,
  /^\.github\/(?!workflows\/checks\.yml$)/,
];

/** Checked by Web CI, but no part of what Vercel deploys. */
const NOT_DEPLOYED = [/^\.github\//, /^scripts\//, /^supabase\//];

const touches = (files, ignored) => files.some((f) => !ignored.some((re) => re.test(f)));

export const touchesSite = (files) => touches(files, NOT_SITE);
export const touchesDeploy = (files) => touches(files, [...NOT_SITE, ...NOT_DEPLOYED]);
export const touchesMigrations = (files) => files.some((f) => f.startsWith("supabase/migrations/"));

/** Which jobs to run, from the compare API's file list ({ filename, previous_filename }). */
export function scopeOf(entries) {
  const files = entries.flatMap((f) => [f.filename, f.previous_filename]).filter(Boolean);
  if (!entries.length || entries.length >= MAX_FILES) return { site: true, migrations: true, files };
  return { site: touchesSite(files), migrations: touchesMigrations(files), files };
}

// Always against main, even for a pull request stacked on another branch: its
// base can become main later without any check running again.
async function checks(head) {
  const { GITHUB_REPOSITORY: repo, GITHUB_TOKEN: token, GITHUB_OUTPUT: output } = process.env;
  const res = await fetch(`https://api.github.com/repos/${repo}/compare/main...${head}`, {
    headers: { accept: "application/vnd.github+json", ...(token && { authorization: `Bearer ${token}` }) },
  });
  if (!res.ok) throw new Error(`compare: ${res.status} ${await res.text()}`);
  const { site, migrations, files } = scopeOf((await res.json()).files ?? []);
  console.log(`site=${site} migrations=${migrations}\n${files.join("\n")}`);
  // Names only label the backup: keep them to one plain line.
  const names = files.filter((f) => touchesMigrations([f])).map((f) => f.split("/").pop().replace(/[^\w.-]/g, "_"));
  if (output) appendFileSync(output, `site=${site}\nmigrations=${migrations}\nmigration_names=${names.join(",")}\n`);
}

// Compares with the branch's last deployment; a branch never deployed is compared
// with main. Vercel's clone is shallow and has no credentials: fetch from the
// public address.
function vercel() {
  const env = process.env;
  const from = env.VERCEL_GIT_PREVIOUS_SHA || (env.VERCEL_ENV === "preview" && "main");
  if (!from) throw new Error("nothing to compare with");
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
  git("fetch", "--quiet", "--depth=1", `https://github.com/${env.VERCEL_GIT_REPO_OWNER}/${env.VERCEL_GIT_REPO_SLUG}.git`, from);
  const files = git("diff", "--name-only", "--no-renames", "FETCH_HEAD", "HEAD").split("\n").filter(Boolean);
  // No difference at all is a redeploy asked for by hand: build it.
  const build = !files.length || touchesDeploy(files);
  console.log(`${build ? "Build" : "Skip"}: ${files.length} files differ from ${from}`);
  return build;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [arg] = process.argv.slice(2);
  try {
    if (arg === "vercel") process.exit(vercel() ? 1 : 0);
    await checks(arg);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
