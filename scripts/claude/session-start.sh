#!/usr/bin/env bash
# Claude Code SessionStart hook (see .claude/settings.json): in cloud sessions only,
# install the site's dependencies and generate Next's route types, so tsc, eslint and
# the tests work from the first command. Never fails the session.
[ "${CLAUDE_CODE_REMOTE:-}" = "true" ] || exit 0
cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}" || exit 0
if [ ! -d node_modules ]; then
  npm ci --no-audit --no-fund --loglevel=error >/tmp/claude-npm-ci.log 2>&1 \
    || echo "npm ci failed, see /tmp/claude-npm-ci.log"
fi
npx --no-install next typegen >/dev/null 2>&1 || true
exit 0
