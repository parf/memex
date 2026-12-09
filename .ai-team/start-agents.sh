#!/usr/bin/env bash
# Open the memex AI team in Kitty; launchers own identity, resume and live-name protection.
set -euo pipefail

team_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
repo_dir=$(git -C "$team_dir" rev-parse --show-toplevel)
run=0
roles=0
stop=0
roster_only=0
dry_run=0
hold_role=''
unhold_role=''
hold_full=0
declare -a selected=()
# Roles --run leaves alone, one name a line; untracked. --hold and --unhold edit it.
holds_file=${MEMEX_HOLDS:-$team_dir/holds.local}
kitty_socket=${KITTY_LISTEN_ON:-}
kitty_bg_image=${KITTY_BG_IMAGE:-$HOME/.config/kitty/bg/mx.png}
# The role a bare --stop leaves running: the CEO, who runs the team. Name it to stop it.
protected=ceo

# The team, in start order: role, tab title, bus name, account, description. A role's account is named
# only here; ACCOUNT turns it into the launcher, and the description and AB_ACCOUNT gain it.
TEAM=(
    'ceo|mx/ceo|#mx/ceo|codex|memex CEO — product and coordination'
    'cto|MX-CTO|#mx/cto|claude-2|memex CTO — technical direction'
    'w1|MX-W1|#mx/w1|claude-3|memex worker 1 — implementation'
    'w2|MX-W2|#mx/w2|claude-2|memex worker 2 — implementation'
    'w3|MX-W3|#mx/w3|claude-1|memex worker 3 — implementation'
    'w-api|MX-W-API|#mx/w-api|api|memex API worker — implementation, Claude Platform API (paid credit)'
    'review|MX-Review|#mx/review|glm|memex independent code review'
)
# Account → launcher command. A new account is one line here.
declare -A ACCOUNT=(
    [claude-1]='ab-claude' [claude-2]='ab-claude -2' [claude-3]='ab-claude -3'
    [claude-4]='ab-claude -4' [claude-5]='ab-claude -5'
    [codex]='ab-codex' [glm]='ab-opencode' [api]='ab-opencode-claude'
)
# Account → its key in `~/bin/ai-usage -c`.
declare -A USAGE_KEY=([claude-1]=claude [claude-2]=claude-2 [claude-3]=claude-3 [claude-4]=claude-4
    [claude-5]=claude-5 [codex]=codex [glm]=glm [api]=claude-api)

declare -a role_list=()
declare -A title_of=() name_of=() account_of=() descr_of=()
for entry in "${TEAM[@]}"; do
    IFS='|' read -r r t n a d <<< "$entry"
    [[ -n ${ACCOUNT[$a]:-} ]] || { echo "start-agents: $r has unknown account '$a' (${!ACCOUNT[*]})" >&2; exit 65; }
    role_list+=("$r"); title_of[$r]=$t; name_of[$r]=$n; account_of[$r]=$a; descr_of[$r]=$d
done

usage() {
    cat <<'EOF'
Usage: start-agents.sh [--run [ROLE ...] | --stop [ROLE ...]] [--roles] [-r] [--dry-run] [--to KITTY_SOCKET]

Without --run, show help, Kitty availability, the roster and current team status only.

Open seven Kitty tabs, each in its own .ai-team/<role>/ starting directory. Each role's account is set
once, in the TEAM table at the top of this script; the roster below shows them.
A ROLE is a role (w1) or its bus name (#mx/w1).

All sessions use --tag memex-team and an explicit AGENT_BUS_NAME, and get AB_ACCOUNT and
", account <account>" in their description.
All sessions receive KITTY_LISTEN_ON so CTO can read tab status lines.
With --run, an unavailable socket starts a detached Kitty with remote control,
then the team starts inside it. Without --run, no windows or agents are started.
Existing conversations resume through ab-*; live names are never taken over.
Active team roles are kept; --run opens tabs only for missing roles.

  --run [ROLE ...]   Open tabs for missing team roles (with ROLEs, only those); each new
                     session is told to read its role (sent, not waited for)
  --stop [ROLE ...]  Close team roles on the selected Kitty socket; no ROLE = every role
                     except ceo, which closes only when named. This session closes last;
                     other teams are untouched
  --roles            Tell every active team session to read its role again
  -r, --roster       Show only the roster: each role's account, its usage and state
  --hold ROLE        Add ROLE to .ai-team/holds.local: --run skips it until --unhold
  --unhold ROLE      Take ROLE off the hold list
  --hold-full        With --run: also skip roles whose account ai-usage reports at its cap
                     (weekly priority X); without ai-usage, skip nothing and say so
  --dry-run          Print what would be opened, closed, sent or written; change nothing
  --to KITTY_SOCKET  Target a Kitty remote-control socket
  -h, --help         Show this help and current team status

Roster usage comes from ~/bin/ai-usage -c when it is installed: percent used, and LEFT until
that window resets. Without it the usage columns stay blank.
EOF
}

die() { local code=$1; shift; echo "start-agents: $*" >&2; exit "$code"; }

while (($#)); do
    case "$1" in
        --run|--stop)
            [[ $1 == --run ]] && run=1 || stop=1
            shift
            while (($#)) && [[ $1 != -* ]]; do selected+=("$1"); shift; done ;;
        --roles) roles=1; shift ;;
        -r|--roster) roster_only=1; shift ;;
        --hold|--unhold)
            (($# >= 2)) && [[ $2 != -* ]] || die 64 "$1 takes a ROLE"
            [[ $1 == --hold ]] && hold_role=$2 || unhold_role=$2
            shift 2 ;;
        --hold-full) hold_full=1; shift ;;
        --dry-run) dry_run=1; shift ;;
        --to)
            (($# >= 2)) && [[ -n $2 ]] || die 64 '--to requires a Kitty socket'
            kitty_socket=$2
            shift 2
            ;;
        -h|--help) usage; exit 0 ;;
        *) echo "start-agents: unknown option: $1" >&2; usage >&2; exit 64 ;;
    esac
done

if (( stop && (run || roles) )); then die 64 '--stop cannot be combined with --run or --roles'; fi
if (( ( ${#hold_role} > 0 ) + ( ${#unhold_role} > 0 ) + run + stop > 1 )); then
    die 64 '--run, --stop, --hold and --unhold are exclusive'
fi
# A ROLE argument → its role.
role_of() {
    local r
    for r in "${role_list[@]}"; do [[ ${1,,} == "$r" || ${1,,} == "${name_of[$r]}" ]] && { echo "$r"; return 0; }; done
    return 1
}
is_held() { [[ -r $holds_file ]] && grep -qxF -- "$1" "$holds_file"; }

# A ROLE argument → its role.
targets=()
for s in "${selected[@]}"; do
    found=''
    for r in "${role_list[@]}"; do [[ ${s,,} == "$r" || ${s,,} == "${name_of[$r]}" ]] && found=$r; done
    [[ -n $found ]] || die 64 "unknown role '$s'; roles: ${role_list[*]}"
    [[ " ${targets[*]} " == *" $found "* ]] || targets+=("$found")    # w1 and #x/w1 are one role
done

# --hold and --unhold: the hold list, rewritten whole beside itself and renamed in.
if [[ -n $hold_role || -n $unhold_role ]]; then
    r=$(role_of "$hold_role$unhold_role") || die 64 "unknown role '$hold_role$unhold_role'; roles: ${role_list[*]}"
    # Writers take an exclusive lock on the list's directory, so two edits never lose one another.
    exec 9<"$(dirname "$holds_file")" && flock --wait 30 9 || die 75 "--hold: could not lock $(dirname "$holds_file") within 30 s; nothing changed"
    if [[ -n $hold_role ]] && is_held "$r"; then echo "$r is already held."; exit 0; fi
    if [[ -n $unhold_role ]] && ! is_held "$r"; then echo "$r is not held."; exit 0; fi
    if (( dry_run )); then
        [[ -n $hold_role ]] && echo "dry-run: add $r to $holds_file" || echo "dry-run: remove $r from $holds_file"
        exit 0
    fi
    tmp=$(mktemp "$holds_file.XXXXXX")
    { [[ -r $holds_file ]] && grep -vxF -- "$r" "$holds_file"; [[ -n $hold_role ]] && echo "$r"; } >"$tmp" || true
    mv "$tmp" "$holds_file"
    [[ -n $hold_role ]] && echo "Held $r: --run skips it until --unhold $r." || echo "Released $r: the next --run starts it."
    exit 0
fi

kitty_args=(@ --to "$kitty_socket")
# The owner's own credential: a caller's token, name or session file would act as that session.
# AGENT_BUS_ADDR stays: it selects the daemon, not the identity.
owner() { env -u AGENT_BUS_TOKEN -u AGENT_BUS_NAME -u AGENT_BUS_SESSION_FILE agent-bus "$@"; }
# A call that opens, closes or sends: printed instead under --dry-run, to the script's own output.
exec 3>&1
act() { if (( dry_run )); then printf 'dry-run: %s\n' "$*" >&3; else "$@"; fi; }

# Nothing from the calling session leaks into the team: a provider key would bill the API, a parent
# launcher's title owner would stop each launcher from decorating its tab, OpenCode settings would
# change the reviewer's model. Launchers set their own (ab-opencode-claude loads its key).
# unset_env applies inside each tab (kitty's own KITTY_* and AB_TAB_TITLE stay); a new Kitty window
# also drops the caller's KITTY_* and AB_TAB_TITLE.
unset_env=(-u AGENT_BUS_TITLE_OWNER -u ANTHROPIC_API_KEY)
while IFS= read -r var; do unset_env+=(-u "$var"); done < <(compgen -e | grep -E '^(OPENCODE|CLAUDE_|CODEX_)')

if (( stop )); then
    for executable in kitty jq; do
        command -v "$executable" >/dev/null 2>&1 || die 69 "missing command: $executable"
    done
    [[ -n $kitty_socket ]] || die 69 '--stop requires KITTY_LISTEN_ON or --to KITTY_SOCKET'
    if ((${#targets[@]} == 0)); then
        for r in "${role_list[@]}"; do [[ $r == "$protected" ]] || targets+=("$r"); done
        printf 'Leaving %s running: name it to stop it.\n' "$protected"
    fi
    re=$(IFS='|'; echo "${targets[*]}")
    windows=$(kitty "${kitty_args[@]}" ls) || exit 69
    # Match launcher identity, never mutable tab titles. Close our own window last.
    ids=$(jq -r --arg self "${KITTY_WINDOW_ID:-}" --arg re "$re" '
        [.[].tabs[].windows[]
         | select((.env.AGENT_BUS_NAME // "") | test("^#mx/(" + $re + ")(@[^@]+)?$"))]
        | sort_by(if (.id | tostring) == $self then 1 else 0 end)
        | .[].id' <<< "$windows")
    if [[ -z $ids ]]; then
        echo 'No matching memex team windows to stop.'
        exit 0
    fi
    status=0
    while IFS= read -r id; do
        printf 'Stopping memex team window %s\n' "$id"
        act kitty "${kitty_args[@]}" close-window --match "id:$id" || status=1
    done <<< "$ids"
    exit "$status"
fi

for executable in agent-bus jq; do
    command -v "$executable" >/dev/null 2>&1 || die 69 "missing command: $executable"
done
agents=$(owner ls --tag memex-team)

is_active() {
    local name=$1
    jq -e --arg name "$name" \
        'any(.[]; ((.readers // 0) > 0) and ((.name == $name) or (.name | startswith($name + "@"))))' \
        <<< "$agents" >/dev/null
}

# Minutes → "41m", "3h14m", "2d20h".
dur() {
    local m=$1
    if (( m < 60 )); then echo "${m}m"
    elif (( m < 1440 )); then echo "$((m / 60))h$((m % 60))m"
    else echo "$((m / 1440))d$((m % 1440 / 60))h"; fi
}
# On a terminal only: usage under 25% green, from 70% yellow, from 90% red; a stopped role dim.
paint() {
    if [[ -t 1 && -z ${NO_COLOR:-} ]]; then
        awk 'BEGIN { G = "\033[32m"; Y = "\033[33m"; R = "\033[31m"; D = "\033[2m"; Z = "\033[0m" }
            NR > 1 { s = $0; out = ""
                while (match(s, /[0-9]+%/)) { p = substr(s, RSTART, RLENGTH - 1) + 0
                    col = p >= 90 ? R : p >= 70 ? Y : p < 25 ? G : ""
                    out = out substr(s, 1, RSTART - 1) col substr(s, RSTART, RLENGTH) (col == "" ? "" : Z)
                    s = substr(s, RSTART + RLENGTH) }
                $0 = out s; if ($0 ~ /stopped *$/) $0 = D $0 Z }
            { print }'
    else
        cat
    fi
}
# Every role with its account, that account's usage and the role's state.
# ~/bin/ai-usage -c as JSON, only when it is installed; empty when missing, slow, failing or not JSON.
usage_data() {
    local json=''
    if [[ -x $HOME/bin/ai-usage ]]; then
        json=$(timeout "${MEMEX_USAGE_TIMEOUT:-20}" "$HOME/bin/ai-usage" -c 2>/dev/null || true)
        jq -e 'type == "object"' <<< "$json" >/dev/null 2>&1 || json=''
    fi
    printf '%s' "$json"
}
show_roster() {
    local usage_json r key h hm wk wm cr state
    usage_json=$(usage_data)
    if [[ -n $usage_json ]]; then
        echo 'Roster (usage % used and LEFT until it resets, from ~/bin/ai-usage -c; CREDIT is API spend):'
    else
        echo 'Roster (no usage: ~/bin/ai-usage is missing or gave nothing):'
    fi
    {
        printf 'ROLE\tAGENT\tACCOUNT\t5H\tLEFT\tWEEK\tLEFT\tSTATE\n'
        for r in "${role_list[@]}"; do
            key=${USAGE_KEY[${account_of[$r]}]:-}; h=-; hm=-; wk=-; wm=-
            if [[ -n $usage_json && -n $key ]]; then
                IFS=$'\t' read -r h hm wk wm cr < <(jq -r --arg k "$key" '.[$k] // {}
                    | [(.["5hr"][0] // "-"), (.["5hr"][1] // "-"), (.weekly[0] // "-"), (.weekly[1] // "-"),
                       (if (.credit | type) == "array" then "$\(.credit[0])/$\(.credit[1])" else "-" end)]
                    | map(tostring) | @tsv' <<< "$usage_json" 2>/dev/null || printf -- '-\t-\t-\t-\t-\n')
                [[ $h =~ ^[0-9]+$ ]] && h="$h%"; [[ $hm =~ ^[0-9]+$ ]] && hm=$(dur "$hm")
                [[ $wk =~ ^[0-9]+$ ]] && wk="$wk%"; [[ $wm =~ ^[0-9]+$ ]] && wm=$(dur "$wm")
                [[ $wk == - && $cr != - ]] && wk=$cr
            fi
            is_active "${name_of[$r]}" && state=live || state=stopped
            is_held "$r" && state="$state, held"
            printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$r" "${name_of[$r]}" "${account_of[$r]}" "$h" "$hm" "$wk" "$wm" "$state"
        done
    } | column -t -s $'\t' | sed 's/^/  /' | paint
}

if (( roster_only )); then show_roster; exit 0; fi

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
    if (( ! dry_run )) && [[ -r $kitty_bg_image ]]; then
        kitty "${kitty_args[@]}" set-background-image --all --layout centered "$kitty_bg_image" >/dev/null 2>&1 || true
    fi
else
    printf 'Kitty: socket unavailable (%s); check Kitty and remote control, or pass --to KITTY_SOCKET.\n' "$kitty_socket"
fi

# A launched session reads its AGENTS.md only when asked, so tell each one once
# its bus name is live.
role_message() {
    local role=$1
    printf 'Read your role now: .ai-team/%s/AGENTS.md, then the role file it links (.ai-team/%s.md) and every shared rule it links (.ai-team/common.md, README.md). Follow them from now on. No reply is needed. Do not start a task because of this message.' "$role" "$role"
}

tell_role() {
    local role=$1 name=$2 out
    # Fire and forget: the message waits in the name's inbox until the session reads it.
    if out=$(act owner send --topic=role --tag="memex-role-$role" "$name" "$(role_message "$role")" 2>&1); then
        (( dry_run )) || printf 'told %s to read its role\n' "$name"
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

# The roles this run concerns: the named ones, else the whole team.
((${#targets[@]})) || targets=("${role_list[@]}")
# Held roles, and with --hold-full roles whose account is at its cap, are left alone.
if (( run )); then
    full=()
    if (( hold_full )); then
        usage_json=$(usage_data)
        if [[ -z $usage_json ]]; then
            echo 'No usage data (~/bin/ai-usage missing, slow or failing): --hold-full skips nothing.'
        else
            for r in "${targets[@]}"; do
                key=${USAGE_KEY[${account_of[$r]}]:-}; [[ -n $key ]] || continue
                [[ $(jq -r --arg k "$key" '.[$k] | (.["week-P"] // .P // "") | tostring' <<< "$usage_json") == X ]] && full+=("$r")
            done
        fi
    fi
    kept=()
    for r in "${targets[@]}"; do
        if is_held "$r"; then echo "Skipping $r: held (--unhold $r)."
        elif [[ " ${full[*]} " == *" $r "* ]]; then echo "Skipping $r: account ${account_of[$r]} is at its cap."
        else kept+=("$r"); fi
    done
    targets=("${kept[@]}")
    ((${#targets[@]})) || { echo 'Nothing to start: every selected role is held.'; exit 0; }
fi
missing=0
for r in "${targets[@]}"; do is_active "${name_of[$r]}" || ((missing += 1)); done

show_roster
printf 'Team roles: %d active, %d missing.\n' "$(( ${#targets[@]} - missing ))" "$missing"
if (( roles )); then
    active=()
    for r in "${targets[@]}"; do is_active "${name_of[$r]}" && active+=("$r:${name_of[$r]}"); done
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
    echo 'All selected memex team roles are active; no tabs opened.'
    exit 0
fi

for r in "${targets[@]}"; do
    [[ -f "$team_dir/$r/AGENTS.md" ]] || die 69 "missing role directory/instructions: .ai-team/$r"
done

# Kitty and the launcher of every selected role that will open a tab, checked before any tab opens.
needed=(kitty)
for r in "${targets[@]}"; do is_active "${name_of[$r]}" || { read -r l _ <<< "${ACCOUNT[${account_of[$r]}]}"; needed+=("$l"); }; done
for executable in $(printf '%s\n' "${needed[@]}" | sort -u); do
    command -v "$executable" >/dev/null 2>&1 || die 69 "missing command: $executable"
done

if (( ! kitty_ready )); then
    [[ ${MEMEX_KITTY_BOOTSTRAPPED:-0} != 1 ]] || die 69 'new Kitty did not provide a working socket; check remote control.'
    [[ -n ${DISPLAY:-} || -n ${WAYLAND_DISPLAY:-} ]] || die 69 'no graphical display; run from a desktop session or pass --to.'
    new_socket="unix:${XDG_RUNTIME_DIR:-/tmp}/memex-kitty-$UID"
    echo 'Opening detached Kitty; the team will start inside it.'
    rerun=(--run "${selected[@]}")
    (( roles )) && rerun+=(--roles)
    (( hold_full )) && rerun+=(--hold-full)    # the rerun skips the same capped accounts
    if (( dry_run )); then act kitty --detach --listen-on "$new_socket" "$team_dir/start-agents.sh" "${rerun[@]}"; exit 0; fi
    exec env "${unset_env[@]}" -u KITTY_LISTEN_ON -u KITTY_WINDOW_ID -u KITTY_PID -u AB_TAB_TITLE \
        MEMEX_KITTY_BOOTSTRAPPED=1 kitty --detach \
        --listen-on "$new_socket" -o allow_remote_control=socket-only \
        -o background_image="$kitty_bg_image" -o background_image_layout=centered \
        --directory "$repo_dir" "$team_dir/start-agents.sh" "${rerun[@]}"
fi

launch_agent() {
    local role=$1 title=${title_of[$1]} name=${name_of[$1]} acct=${account_of[$1]}
    local -a launcher
    read -r -a launcher <<< "${ACCOUNT[$acct]}"
    if is_active "$name"; then
        printf 'Keeping %s (%s): already active.\n' "$title" "$name"
        return
    fi
    local launcher_path
    launcher_path=$(command -v "${launcher[0]}")
    local command=(kitty "${kitty_args[@]}" launch --type=tab
        --tab-title "$title" --title "$title" --cwd "$team_dir/$role"
        --env "AGENT_BUS_NAME=$name"
        --env "AB_ACCOUNT=$acct"
        --env "KITTY_LISTEN_ON=$kitty_socket")
    # Keep the team prefix when ab-codex takes over the first tab's title.
    if [[ $role == ceo ]]; then
        command+=(--env "AB_TAB_TITLE=$title")
    fi
    command+=(env "${unset_env[@]}" "$launcher_path" "${launcher[@]:1}" --tag memex-team
        --descr "${descr_of[$role]}, account $acct")

    printf 'Starting %s (%s) on %s\n' "$title" "$name" "$acct"
    act "${command[@]}"
    started+=("$role:$name")
}

started=()
for r in "${targets[@]}"; do launch_agent "$r"; done
(( ${#started[@]} )) && tell_roles "${started[@]}"
exit 0
