#!/usr/bin/env bash
# Updates the bot on the VM from the release branch: fetch, and when release has moved
# past the last healthy deploy, reset the checkout, install, build, restart the bot and
# wait for its health endpoint. gdgoc-bot-update.timer runs it every 5 minutes through
# gdgoc-bot-update.service; see docs/DEPLOY.md.
#
#   systemctl --user start gdgoc-bot-update     # run it now
#   journalctl --user -u gdgoc-bot-update       # what it did
#
# A failed install, build or health check exits non-zero and is retried on the next run.
# The last healthy commit is kept in ~/.local/state/gdgoc-bot/deployed; delete that file
# to redeploy the same commit.
set -euo pipefail

# Everything runs inside main, which bash parses whole before running: `git reset` below
# rewrites this very file, and bash otherwise reads a script while it runs it.
main() {
  local repo state env_file service branch port target deployed last

  repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
  state=${XDG_STATE_HOME:-$HOME/.local/state}/gdgoc-bot
  env_file=${XDG_CONFIG_HOME:-$HOME/.config}/gdgoc-bot/env
  service=gdgoc-bot.service
  branch=release
  mkdir -p "$state"

  exec 9>"$state/update.lock"
  if ! flock -n 9; then
    echo "another update is running"
    return 0
  fi

  cd "$repo"
  git fetch --quiet --no-tags origin "+refs/heads/$branch:refs/remotes/origin/$branch"
  target=$(git rev-parse "refs/remotes/origin/$branch")
  deployed=$(cat "$state/deployed" 2>/dev/null || true)
  if [[ "$target" == "$deployed" ]]; then
    return 0
  fi

  last=${deployed:0:7}
  echo "deploying $(git log -1 --format='%h %s' "$target") (last healthy: ${last:-none})"
  git reset --quiet --hard "$target"

  # devDependencies are needed to build, and CI=true lets pnpm rebuild node_modules
  # without asking when its layout changes.
  unset NODE_ENV
  CI=true pnpm install --frozen-lockfile --reporter=append-only
  pnpm build

  systemctl --user restart "$service"

  port=$(sed -n 's/^HEALTH_PORT=["'\'']\{0,1\}\([0-9]*\).*/\1/p' "$env_file" 2>/dev/null | tail -n 1 || true)
  if ! wait_for_health "http://127.0.0.1:${port:-3110}/health" 90; then
    echo "the bot did not report healthy within 90 s after the restart" >&2
    systemctl --user --no-pager --lines=20 status "$service" >&2 || true
    return 1
  fi

  echo "$target" >"$state/deployed"
  echo "deployed ${target:0:7}; the bot is connected"
  warn_on_changed_units "$repo/deploy"
}

wait_for_health() {
  local url=$1 deadline=$((SECONDS + $2))
  while ((SECONDS < deadline)); do
    if curl --silent --fail --max-time 2 --output /dev/null "$url"; then
      return 0
    fi
    sleep 3
  done
  return 1
}

# The units are copied into ~/.config/systemd/user by hand, so a release that changes
# them takes effect only after they are copied again (docs/DEPLOY.md).
warn_on_changed_units() {
  local unit installed
  for unit in "$1"/*.service "$1"/*.timer; do
    installed=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$(basename "$unit")
    if ! cmp --silent "$unit" "$installed"; then
      echo "$(basename "$unit") in the checkout differs from the installed unit; reinstall it (docs/DEPLOY.md)" >&2
    fi
  done
}

# On one line, so bash never reads past it after main has rewritten the file.
main "$@"; exit $?
