#!/usr/bin/env bash
# Open the memex AI team in Kitty; launchers own identity, resume and live-name protection.
set -euo pipefail

team_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
repo_dir=$(git -C "$team_dir" rev-parse --show-toplevel)
run=0
roles=0
stop=0
kitty_socket=${KITTY_LISTEN_ON:-}
kitty_bg_image=${KITTY_BG_IMAGE:-$HOME/.config/kitty/bg/mx.png}

usage() {
    cat <<'EOF'
Usage: start-agents.sh [--run | --stop] [--roles] [--to KITTY_SOCKET]

Without --run, show help, Kitty availability and current team status only.

Open seven Kitty tabs, each in its own .ai-team/<role>/ starting directory:
  mx/ceo      #mx/ceo       ab-codex
  MX-CTO      #mx/cto       ab-claude -2
  MX-W1       #mx/w1        ab-claude -3
  MX-W2       #mx/w2        ab-claude -2
  MX-W3       #mx/w3        ab-claude
  MX-W-API    #mx/w-api     ab-opencode-claude    (Claude API, paid)
  MX-Review   #mx/review    ab-opencode           (GLM)

All sessions use --tag memex-team and an explicit AGENT_BUS_NAME.
All sessions receive KITTY_LISTEN_ON so CTO can read tab status lines.
With --run, an unavailable socket starts a detached Kitty with remote control,
then the team starts inside it. Without --run, no windows or agents are started.
Existing conversations resume through ab-*; live names are never taken over.
Active team roles are kept; --run opens tabs only for missing roles.

  --run              Open tabs for missing team roles; each new session is told
                     to read its role (sent, not waited for)
  --stop             Close all seven team roles on the selected Kitty socket
                     (including this session); other teams are untouched
  --roles            Tell every active team session to read its role again
  --to KITTY_SOCKET  Target a Kitty remote-control socket
  -h, --help         Show this help and current team status
EOF
}

while (($#)); do
    case "$1" in
        --run) run=1; shift ;;
        --roles) roles=1; shift ;;
        --stop) stop=1; shift ;;
        --to)
            if (($# < 2)) || [[ -z $2 ]]; then
                echo 'start-agents: --to requires a Kitty socket' >&2
                exit 64
            fi
            kitty_socket=$2
            shift 2
            ;;
        -h|--help) usage; exit 0 ;;
        *) echo "start-agents: unknown option: $1" >&2; usage >&2; exit 64 ;;
    esac
done

if (( stop && (run || roles) )); then
    echo 'start-agents: --stop cannot be combined with --run or --roles' >&2
    exit 64
fi

kitty_args=(@ --to "$kitty_socket")

# Nothing from the calling session leaks into the team: a provider key would bill the API, a parent
# launcher's title owner would stop each launcher from decorating its tab, OpenCode settings would
# change the reviewer's model. Launchers set their own (ab-opencode-claude loads its key).
# unset_env applies inside each tab (kitty's own KITTY_* and AB_TAB_TITLE stay); a new Kitty window
# also drops the caller's KITTY_* and AB_TAB_TITLE.
unset_env=(-u AGENT_BUS_TITLE_OWNER -u ANTHROPIC_API_KEY)
while IFS= read -r var; do unset_env+=(-u "$var"); done < <(compgen -e | grep -E '^(OPENCODE|CLAUDE_|CODEX_)')

if (( stop )); then
    for executable in kitty jq; do
        command -v "$executable" >/dev/null 2>&1 || {
            echo "start-agents: missing command: $executable" >&2
            exit 69
        }
    done
    [[ -n $kitty_socket ]] || {
        echo 'start-agents: --stop requires KITTY_LISTEN_ON or --to KITTY_SOCKET' >&2
        exit 69
    }
    windows=$(kitty "${kitty_args[@]}" ls) || exit 69
    # Match launcher identity, never mutable tab titles. Close our own window last.
    ids=$(jq -r --arg self "${KITTY_WINDOW_ID:-}" '
        [.[].tabs[].windows[]
         | select((.env.AGENT_BUS_NAME // "")
                  | test("^#mx/(ceo|cto|w1|w2|w3|w-api|review)(@[^@]+)?$"))]
        | sort_by(if (.id | tostring) == $self then 1 else 0 end)
        | .[].id' <<< "$windows")
    if [[ -z $ids ]]; then
        echo 'No memex team windows to stop.'
        exit 0
    fi
    status=0
    while IFS= read -r id; do
        printf 'Stopping memex team window %s\n' "$id"
        kitty "${kitty_args[@]}" close-window --match "id:$id" || status=1
    done <<< "$ids"
    exit "$status"
fi

if (( ! run )); then
    usage
    printf '\n'
fi

kitty_ready=0
if ! command -v kitty >/dev/null 2>&1; then
    echo 'Kitty: not installed; install Kitty before starting the team.'
elif [[ -z $kitty_socket ]]; then
    echo 'Kitty: no socket configured (KITTY_LISTEN_ON is empty).'
    echo 'Use --run to open a detached Kitty with a socket, or --to for an existing socket.'
elif kitty "${kitty_args[@]}" ls >/dev/null 2>&1; then
    printf 'Kitty: remote control ready (%s).\n' "$kitty_socket"
    kitty_ready=1
    [[ -r $kitty_bg_image ]] && kitty "${kitty_args[@]}" set-background-image --all --layout centered "$kitty_bg_image" >/dev/null 2>&1 || true
else
    printf 'Kitty: socket unavailable (%s); check Kitty and remote control, or pass --to KITTY_SOCKET.\n' "$kitty_socket"
fi

for executable in agent-bus jq; do
    if ! command -v "$executable" >/dev/null 2>&1; then
        echo "start-agents: missing command: $executable" >&2
        exit 69
    fi
done

agents=$(agent-bus ls --tag memex-team)
expected_names=(
    '#mx/ceo'
    '#mx/cto'
    '#mx/w1'
    '#mx/w2'
    '#mx/w3'
    '#mx/w-api'
    '#mx/review'
)

is_active() {
    local name=$1
    jq -e --arg name "$name" \
        'any(.[]; ((.readers // 0) > 0) and ((.name == $name) or (.name | startswith($name + "@"))))' \
        <<< "$agents" >/dev/null
}

# A launched session reads its AGENTS.md only when asked, so tell each one once
# its bus name is live.
role_message() {
    local role=$1
    printf 'Read your role now: .ai-team/%s/AGENTS.md, then the role file it links (.ai-team/%s.md) and every shared rule it links (.ai-team/common.md, README.md). Follow them from now on. No reply is needed. Do not start a task because of this message.' "$role" "$role"
}

tell_role() {
    local role=$1 name=$2 out
    # Fire and forget: the message waits in the name's inbox until the session reads it.
    if out=$(agent-bus send --topic=role --tag="memex-role-$role" "$name" "$(role_message "$role")" 2>&1); then
        printf 'told %s to read its role\n' "$name"
    else
        printf 'start-agents: could not send to %s: %s\n' "$name" "$out" >&2
        return 1
    fi
}

# Send each role message at once; a name with no record yet (a first start) is retried for 30 s.
tell_roles() {
    local pending=("$@") retry deadline=$((SECONDS + 30)) entry failed=0
    while ((${#pending[@]})); do
        retry=()
        for entry in "${pending[@]}"; do
            tell_role "${entry%%:*}" "${entry#*:}" 2>/dev/null || retry+=("$entry")
        done
        pending=("${retry[@]}")
        ((${#pending[@]})) || break
        ((SECONDS < deadline)) || break
        sleep 3
    done
    for entry in "${pending[@]}"; do
        tell_role "${entry%%:*}" "${entry#*:}" || failed=1
    done
    return "$failed"
}

missing=0
for name in "${expected_names[@]}"; do
    if ! is_active "$name"; then
        ((missing += 1))
    fi
done

if jq -e 'length > 0' <<< "$agents" >/dev/null; then
    echo 'Registered memex-team-tagged agents (readers 0 = not running):'
    jq -r '.[] | "\(.name) — \(.descr // "") [readers=\(.readers // "?")]"' <<< "$agents"
else
    echo 'No registered memex-team-tagged agents.'
fi

printf 'Team roles: %d active, %d missing.\n' "$(( ${#expected_names[@]} - missing ))" "$missing"
roles_of=(ceo cto w1 w2 w3 w-api review)
if (( roles )); then
    active=()
    for i in "${!expected_names[@]}"; do
        is_active "${expected_names[i]}" && active+=("${roles_of[i]}:${expected_names[i]}")
    done
    if ((${#active[@]} == 0)); then
        echo 'No active team session to tell.'
    else
        tell_roles "${active[@]}" || status=1
    fi
    (( run )) || exit "${status:-0}"
fi
if (( ! run )); then
    exit 0
fi
if (( missing == 0 )); then
    echo 'All memex team roles are active; no tabs opened.'
    exit 0
fi

for role in ceo cto w1 w2 w3 w-api review; do
    if [[ ! -f "$team_dir/$role/AGENTS.md" ]]; then
        echo "start-agents: missing role directory/instructions: .ai-team/$role" >&2
        exit 69
    fi
done

for executable in kitty ab-codex ab-claude ab-opencode ab-opencode-claude; do
    if ! command -v "$executable" >/dev/null 2>&1; then
        echo "start-agents: missing command: $executable" >&2
        exit 69
    fi
done

if (( ! kitty_ready )); then
    if [[ ${MEMEX_KITTY_BOOTSTRAPPED:-0} == 1 ]]; then
        echo 'start-agents: new Kitty did not provide a working socket; check remote control.' >&2
        exit 69
    fi
    if [[ -z ${DISPLAY:-} && -z ${WAYLAND_DISPLAY:-} ]]; then
        echo 'start-agents: no graphical display; run from a desktop session or pass --to.' >&2
        exit 69
    fi
    new_socket="unix:${XDG_RUNTIME_DIR:-/tmp}/memex-kitty-$UID"
    echo 'Opening detached Kitty; the team will start inside it.'
    exec env "${unset_env[@]}" -u KITTY_LISTEN_ON -u KITTY_WINDOW_ID -u KITTY_PID -u AB_TAB_TITLE \
        MEMEX_KITTY_BOOTSTRAPPED=1 kitty --detach \
        --listen-on "$new_socket" -o allow_remote_control=socket-only \
        -o background_image="$kitty_bg_image" -o background_image_layout=centered \
        --directory "$repo_dir" "$team_dir/start-agents.sh" --run
fi

launch_agent() {
    local role=$1 title=$2 name=$3 description=$4 launcher=$5
    shift 5
    if is_active "$name"; then
        printf 'Keeping %s (%s): already active.\n' "$title" "$name"
        return
    fi
    local launcher_path
    launcher_path=$(command -v "$launcher")
    local command=(kitty "${kitty_args[@]}" launch --type=tab
        --tab-title "$title" --title "$title" --cwd "$team_dir/$role"
        --env "AGENT_BUS_NAME=$name"
        --env "KITTY_LISTEN_ON=$kitty_socket")
    # Keep the team prefix when ab-codex takes over the first tab's title.
    if [[ $role == ceo ]]; then
        command+=(--env "AB_TAB_TITLE=$title")
    fi
    command+=(env "${unset_env[@]}" "$launcher_path" "$@" --tag memex-team --descr "$description")

    printf 'Starting %s (%s)\n' "$title" "$name"
    "${command[@]}"
    started+=("$role:$name")
}

started=()

launch_agent ceo mx/ceo '#mx/ceo' 'memex CEO — product and coordination' ab-codex
launch_agent cto MX-CTO '#mx/cto' 'memex CTO — technical direction, Claude account 2' ab-claude -2
launch_agent w1 MX-W1 '#mx/w1' 'memex worker 1 — implementation, Claude account 3' ab-claude -3
launch_agent w2 MX-W2 '#mx/w2' 'memex worker 2 — implementation, Claude account 2' ab-claude -2
launch_agent w3 MX-W3 '#mx/w3' 'memex worker 3 — implementation, Claude account 1' ab-claude
launch_agent w-api MX-W-API '#mx/w-api' 'memex API worker — implementation, Claude Platform API (paid credit)' ab-opencode-claude
launch_agent review MX-Review '#mx/review' 'memex independent code review, GLM' ab-opencode
(( ${#started[@]} )) && tell_roles "${started[@]}"
