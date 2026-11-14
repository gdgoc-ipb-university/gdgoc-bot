#!/usr/bin/env bash
# Pushes the bot's health to an Uptime Kuma push monitor on another host. The monitor
# turns red when the bot reports unhealthy, and also when the bot, this timer or the whole
# host stops, because the pushes stop. gdgoc-bot-heartbeat.timer runs it every minute
# through gdgoc-bot-heartbeat.service; see "Heartbeat" in docs/DEPLOY.md.
#
#   systemctl --user start gdgoc-bot-heartbeat    # push now
#   journalctl --user -u gdgoc-bot-heartbeat      # what it did
#
# The push URL is a secret. It is read from $HEARTBEAT_URL_FILE, by default
# ~/credentials/gdgoc-bot/heartbeat, and handed to curl on stdin, so it never appears in
# the journal or in a process list. Without that file a run logs one line and pushes
# nothing, so the units can be installed before the monitor exists. Every run exits 0: a
# failed push is logged, and the monitor notices the missing push on its own.
set -uo pipefail

# Everything runs inside main, which bash parses whole before running: update.sh may
# rewrite this file in the checkout while it runs.
main() {
  local url_file url env_file port response code body status msg ping
  local -a query

  url_file=${HEARTBEAT_URL_FILE:-$HOME/credentials/gdgoc-bot/heartbeat}
  if [[ -s "$url_file" && ! -r "$url_file" ]]; then
    echo "cannot read $url_file, so nothing was pushed"
    return 0
  fi
  url=$(grep -o -m 1 '[^[:space:]]\{1,\}' "$url_file" 2>/dev/null | head -n 1)
  if [[ -z "$url" ]]; then
    echo "no push URL in $url_file, so nothing was pushed"
    return 0
  fi
  # Kuma shows the URL with ?status=up&msg=OK&ping=; the query is added below instead.
  url=${url%%\?*}
  if [[ ! "$url" =~ ^https?://[^\"\\]+$ ]]; then
    echo "$url_file does not hold an http(s) push URL, so nothing was pushed"
    return 0
  fi

  env_file=${XDG_CONFIG_HOME:-$HOME/.config}/gdgoc-bot/env
  port=$(sed -n 's/^HEALTH_PORT=["'\'']\{0,1\}\([0-9]*\).*/\1/p' "$env_file" 2>/dev/null | tail -n 1)
  response=$(curl --disable --silent --connect-timeout 2 --max-time 5 --write-out '\n%{http_code}' \
    "http://127.0.0.1:${port:-3110}/health" 2>/dev/null)
  code=${response##*$'\n'}
  body=${response%$'\n'*}

  if [[ "$code" == 200 ]]; then
    status=up
    msg=OK
    ping=$(sed -n 's/.*"gatewayPingMs":\([0-9]\{1,\}\).*/\1/p' <<<"$body")
  else
    status=down
    msg=$(sed -n 's/.*"status":"\([a-z ]\{1,\}\)".*/\1/p' <<<"$body")
    ping=
    if [[ "$code" == 503 && -n "$msg" ]]; then
      : # starting or reconnecting, as the bot says
    elif [[ -z "$code" || "$code" == 000 ]]; then
      msg="no answer from /health"
    else
      msg="/health answered $code"
    fi
  fi

  query=(--data-urlencode "status=$status" --data-urlencode "msg=$msg")
  if [[ -n "$ping" ]]; then
    query+=(--data-urlencode "ping=$ping")
  fi
  code=$(printf 'url = "%s"\n' "$url" |
    curl --disable --config - --get "${query[@]}" --silent --connect-timeout 5 --max-time 10 \
      --output /dev/null --write-out '%{http_code}' 2>/dev/null)
  if [[ "$code" != 2?? ]]; then
    echo "pushing $status failed (HTTP ${code:-000}); the monitor will notice the missing push"
  elif [[ "$status" == down ]]; then
    echo "pushed down: $msg"
  fi
  return 0
}

# On one line, so bash never reads past it after update.sh has rewritten the file.
main "$@"; exit $?
