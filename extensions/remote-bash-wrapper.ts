function shellQuote(v: string): string {
  return `'${v.replace(/'/g, `'"'"'`)}'`;
}

export function buildRemoteBashScript(command: string, remoteCwd: string, timeout?: number): string {
  const commandBase64 = Buffer.from(command).toString("base64");
  const timeoutSeconds = Number.isFinite(timeout) && timeout && timeout > 0 ? Math.floor(timeout) : 0;
  return `set +m
export PAGER=cat GIT_PAGER=cat GIT_TERMINAL_PROMPT=0 CI=1 NO_COLOR=1 TERM=dumb NPM_CONFIG_PROGRESS=false npm_config_progress=false
cd -- ${shellQuote(remoteCwd)} || exit $?
__pi_tmp="$(mktemp -d /tmp/pi-ssh-mapped.XXXXXX)" || exit 125
cleanup() { rm -rf "$__pi_tmp"; }
trap cleanup EXIT
__pi_cmd="$__pi_tmp/command.sh"
printf '%s' ${shellQuote(commandBase64)} | base64 -d > "$__pi_cmd" || exit 125
__pi_timed_out="$__pi_tmp/timed-out"
setsid bash --noprofile --norc "$__pi_cmd" </dev/null &
__pi_pid=$!
__pi_watch=
terminate_child() {
  kill -TERM "-$__pi_pid" 2>/dev/null || kill -TERM "$__pi_pid" 2>/dev/null || true
  sleep 1
  kill -KILL "-$__pi_pid" 2>/dev/null || true
}
if [ ${timeoutSeconds} -gt 0 ]; then
  ( sleep ${timeoutSeconds}; touch "$__pi_timed_out"; terminate_child ) >/dev/null 2>&1 </dev/null &
  __pi_watch=$!
fi
trap 'terminate_child; exit 130' HUP INT TERM
wait "$__pi_pid"
__pi_ec=$?
if [ -n "$__pi_watch" ]; then
  kill "$__pi_watch" 2>/dev/null || true
  wait "$__pi_watch" 2>/dev/null || true
fi
if [ -f "$__pi_timed_out" ]; then exit 124; fi
exit "$__pi_ec"
`;
}
