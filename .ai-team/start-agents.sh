#!/usr/bin/env bash
# Open the memex AI team in Kitty; launchers own identity, resume and live-name protection.
# Which account each role runs on lives in ONE place: .ai-team/roster.
set -euo pipefail

team_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
repo_dir=$(git -C "$team_dir" rev-parse --show-toplevel)
TAG=memex-team
roster_file=${MEMEX_ROSTER:-$team_dir/roster}
# Temporary holds, one per line: role-or-account TAB until TAB reason TAB set-at. Untracked.
hold_file=${MEMEX_HOLD:-$team_dir/hold}
run=0; fresh=0; stop=0; roles_flag=0; roster_only=0; dry_run=0; hold_full=0; soft=0
hold_role=''; hold_until='-'; hold_reason=''; unhold_role=''
switch_role=''; switch_to=''; switch_only=''
switch_wait=${MEMEX_SWITCH_WAIT:-15m}
declare -a run_roles=() stop_roles=() overrides=()
kitty_socket=${KITTY_LISTEN_ON:-}
kitty_bg_image=${KITTY_BG_IMAGE:-$HOME/.config/kitty/bg/mmx.png}
# The role a bare --stop leaves running: the CEO, who runs the team. Name it to stop it.
protected=ceo

# Account name (roster column 2) → launcher command. A new account is one line here.
declare -A ACCOUNT=(
    [claude-1]='ab-claude' [claude-2]='ab-claude -2' [claude-3]='ab-claude -3'
    [claude-4]='ab-claude -4' [claude-5]='ab-claude -5'
    [codex]='ab-codex' [astra]='ab-codex -m gpt-6.3-astra -c model_reasoning_effort=high' [glm]='ab-opencode' [api]='ab-opencode-claude'
    [agy]='ab-agy'
)
# Account → its key in `~/bin/ai-usage -c`.
declare -A USAGE_KEY=([claude-1]=claude [claude-2]=claude-2 [claude-3]=claude-3 [claude-4]=claude-4
    [claude-5]=claude-5 [codex]=codex [astra]=codex [glm]=glm [api]=claude-api [agy]=agy)
# Account → the window-name prefix of its pool in that key (agy reports gemini-5h, gemini-weekly, ...).
declare -A USAGE_POOL=([agy]=gemini)
# Accounts tied to their role: --switch never moves a role onto or off them.
declare -A FIXED_ACCOUNT=([api]=1)

declare -a roles=()
declare -A account=() title=() descr=()

usage() {
    cat <<'EOF'
Usage: start-agents.sh [-r | --run [ROLE ...] [--fresh] [--as ROLE=ACCOUNT ...] [--roles] [--hold-full] | --roles
                        | --switch ROLE ACCOUNT | --hold ROLE|ACCOUNT [UNTIL] [REASON] [--soft] | --unhold ROLE|ACCOUNT
                        | --hold-full | --stop [ROLE ...|held] | --stop-held] [--dry-run] [--to KITTY_SOCKET]

Without options: this help, the roster with account usage, Kitty availability and team status.

Opens one Kitty tab per role, each in its own .ai-team/<role>/ starting directory. The account of every role is
set in ONE file, .ai-team/roster (role · account · tab title · description); its order is the start order.
A ROLE is a role (w1) or its bus name (#mmx/w1).

All sessions use --tag memex-team and AGENT_BUS_NAME=#mmx/<role>, get AB_ACCOUNT and ", account <account>" in
their description, and receive KITTY_LISTEN_ON so CTO can read tab status lines. With --run, an unavailable
socket starts a detached Kitty with remote control, then the team starts inside it. Live names are never taken
over: --run opens tabs only for missing roles. Each new session is told to read its role and its HANDOFF.md.

  --run [ROLE ...]       Open the missing team tabs; with ROLEs, only those (e.g. --run w2). Held roles are skipped
  --fresh                With --run: start each role in a new session, like /clear (the launcher's --fresh);
                         the old transcript stays on disk. Only a HANDOFF.md carries context over
  --as ROLE=ACCOUNT      With --run: start ROLE on ACCOUNT this time only (repeatable), roster unchanged
  --roles                Tell every active team session to read its role again
  --switch ROLE ACCOUNT  Move a role to another account for good:
                           1. asks #mmx/ROLE on the bus to stop at a safe boundary, commit owned work and write
                              .ai-team/ROLE/HANDOFF.md (waits MEMEX_SWITCH_WAIT, default 15m);
                           2. closes its tab, writes ACCOUNT into the roster;
                           3. starts it on ACCOUNT; the new session reads and deletes the handoff.
                         A role that is not running only gets its roster row changed. w-api is API-only: its
                         account (api) never switches.
  --hold ROLE|ACCOUNT [UNTIL] [REASON]
                         UNTIL: YYYY-MM-DD, YYYY-MM-DDTHH:MM (local time), a duration such as 2d20h, 3h, 45m,
                         or - (until --unhold, the default). Kept in .ai-team/hold; the roster stays as it is.
                         --run skips a held role; a running one is stopped (its tab closed). Expired holds drop
                         out by themselves. An ACCOUNT (e.g. claude-2) holds every role the roster puts on it.
                         --soft: mark only, running roles keep running (STATE "live, held"); --stop-held ends them.
  --unhold ROLE|ACCOUNT  Clear the hold; the next --run starts the role again.
  --hold-full            Soft-hold every worker (w*, w-api, review) whose account's WEEKLY pool (or API credit)
                         has ai-usage priority X: until the week resets (98% used), else for an hour, rechecked.
                         Lifts its own automatic holds once the account is usable again; manual holds stay.
                         With --run, this happens first, then the start skips the held roles.
  --stop [ROLE ...]      Close team windows on the Kitty socket, this session last; windows are found by
                         AGENT_BUS_NAME (#mmx/<role>), other teams are untouched. No ROLE = every role except ceo,
                         which closes only when named. `held` = every running role that is on hold.
                         Write HANDOFF.md first where work is in progress.
  --stop-held            Same as --stop held.
  -r, --roster           Show only the roster table (accounts, usage from ~/bin/ai-usage -c, live state)
  --dry-run              Print what would be opened, closed, sent or written; change nothing
  --to KITTY_SOCKET      Target a Kitty remote-control socket
  -h, --help             Show this help and current team status
EOF
}

die() { local code=$1; shift; echo "start-agents: $*" >&2; exit "$code"; }
need() { local e; for e in "$@"; do command -v "$e" >/dev/null 2>&1 || die 69 "missing command: $e"; done; }

# A call that opens, closes, sends or writes: printed instead under --dry-run, to the script's own output.
exec 3>&1
act() { if (( dry_run )); then printf 'dry-run: %s\n' "$*" >&3; else "$@"; fi; }
# The owner's own credential: a caller's token, name or session file would act as that session.
# AGENT_BUS_ADDR stays: it selects the daemon, not the identity.
owner() { env -u AGENT_BUS_TOKEN -u AGENT_BUS_NAME -u AGENT_BUS_SESSION_FILE agent-bus "$@"; }

# Reads the roster (role account title description), then applies --as overrides.
load_roster() {
    local line role acct t text o
    [[ -r $roster_file ]] || die 69 "roster missing: $roster_file"
    while IFS= read -r line || [[ -n $line ]]; do
        [[ $line =~ ^[[:space:]]*(#|$) ]] && continue
        read -r role acct t text <<< "$line"
        [[ -n $t ]] || die 65 "roster: $role needs account, title and description"
        [[ -n ${ACCOUNT[$acct]:-} ]] || die 65 "roster: $role has unknown account '$acct' (known: ${!ACCOUNT[*]})"
        [[ -z ${account[$role]:-} ]] || die 65 "roster: $role is listed twice"
        roles+=("$role"); account[$role]=$acct; title[$role]=$t; descr[$role]=$text
    done < "$roster_file"
    for o in "${overrides[@]}"; do
        role=$(role_of "${o%%=*}") || die 64 "--as: no role '${o%%=*}' in the roster"
        acct=${o#*=}
        [[ -n ${ACCOUNT[$acct]:-} ]] || die 64 "--as: unknown account '$acct' (known: ${!ACCOUNT[*]})"
        account[$role]=$acct
    done
}

# A ROLE argument (w1 or #mmx/w1) → its role.
role_of() {
    local s=${1,,}
    s=${s#\#mmx/}; s=${s#\#mx/}
    [[ -n ${account[$s]:-} ]] && { echo "$s"; return 0; }
    return 1
}

# Epoch of a hold's UNTIL ('-' = indefinite → far future).
until_epoch() { [[ $1 == - ]] && echo 9999999999 || date -d "${1/T/ }" +%s; }

# Prints "UNTIL<TAB>REASON" of KEY's hold while it is in force; nothing when KEY is not held.
hold_key() {
    local key=$1 r u why
    [[ -r $hold_file ]] || return 0
    while IFS=$'\t' read -r r u why _; do
        [[ $r == "$key" ]] || continue
        (( $(until_epoch "$u") > $(date +%s) )) && printf '%s\t%s\n' "$u" "$why"
        return 0
    done < "$hold_file"
}

# A role is held by its own hold or by a hold on its account (then the reason names the account).
hold_of() {
    local role=$1 h u why
    h=$(hold_key "$role")
    [[ -n $h ]] && { printf '%s\n' "$h"; return 0; }
    h=$(hold_key "${account[$role]:-}")
    [[ -n $h ]] || return 0
    IFS=$'\t' read -r u why <<< "$h"
    printf '%s\t%s\n' "$u" "account ${account[$role]}: $why"
}

# Roles a hold or unhold NAME covers: the role itself, or every role on account NAME.
hold_roles() {
    local name=$1 role
    if [[ -n ${account[$name]:-} ]]; then echo "$name"; return; fi
    for role in "${roles[@]}"; do [[ ${account[$role]} == "$name" ]] && echo "$role"; done
    return 0
}

# Rewrites the hold file without KEY's line and without expired lines; then appends LINE when given.
# Writers take an exclusive lock on the file's directory, so two edits never lose one another.
hold_write() {
    local key=$1 line=${2:-} r u rest tmp
    if (( dry_run )); then
        [[ -n $line ]] && printf 'dry-run: hold %s\n' "${line//$'\t'/ | }" || printf 'dry-run: unhold %s\n' "$key"
        return 0
    fi
    exec 9<"$(dirname "$hold_file")"
    flock --wait 30 9 || die 75 "could not lock $(dirname "$hold_file") within 30 s; nothing changed"
    tmp=$(mktemp "$hold_file.XXXXXX")
    if [[ -r $hold_file ]]; then
        while IFS=$'\t' read -r r u rest; do
            [[ -z $r || $r == "$key" ]] && continue
            (( $(until_epoch "$u") > $(date +%s) )) || continue
            printf '%s\t%s\t%s\n' "$r" "$u" "$rest"
        done < "$hold_file" > "$tmp"
    fi
    [[ -z $line ]] || printf '%s\n' "$line" >> "$tmp"
    chmod 664 "$tmp"; mv "$tmp" "$hold_file"
    exec 9<&-
}

# Live team agents (a reader attached); a stopped agent keeps its record and must be relaunched.
live_agents() { owner ls --tag "$TAG" | jq '[.[] | select((.readers // 0) > 0)]'; }
# Sessions started before the rename to mmx still run as #mx/<role>: they count as live and can be stopped.
is_live() { jq -e --arg r "$1" 'any(.[]; .name | test("^#m?mx/" + $r + "(@[^@]+)?$"))' <<< "$2" >/dev/null; }

# Kitty window ids of team agents whose AGENT_BUS_NAME matches the role regex; the caller's own window last.
# Matches launcher identity, never mutable tab titles.
team_windows() {
    local re=$1 windows
    windows=$(kitty "${kitty_args[@]}" ls) || return 69
    jq -r --arg self "${KITTY_WINDOW_ID:-}" --arg re "$re" '
        [.[].tabs[].windows[]
         | select((.env.AGENT_BUS_NAME // "") | test("^#m?mx/(" + $re + ")(@[^@]+)?$"))]
        | sort_by(if (.id | tostring) == $self then 1 else 0 end)
        | .[] | "\(.id) \(.env.AGENT_BUS_NAME)"' <<< "$windows"
}

# Closes the Kitty windows of the given roles (regex alternation), this script's own window last.
close_roles() {
    local re=$1 ids id name status=0
    ids=$(team_windows "$re") || return 69
    [[ -n $ids ]] || { echo 'No matching memex team windows.'; return 0; }
    while read -r id name; do
        printf 'Stopping %s (window %s)\n' "$name" "$id"
        act kitty "${kitty_args[@]}" close-window --match "id:$id" || status=1
    done <<< "$ids"
    return "$status"
}

# Renders TSV from stdin as a table: $1 = header list (AGENT,ACCOUNT,...), $2 = right-aligned columns.
# On a terminal (NO_COLOR unset) usage cells turn green/yellow/red by percent, states by meaning.
table() {
    local color=0
    [[ ( -t 1 || -n ${CLICOLOR_FORCE:-} ) && -z ${NO_COLOR:-} ]] && color=1
    column -t -s $'\t' -N "$1" ${2:+-R "$2"} -o ' │ ' | sed 's/^/  /' | awk -v c="$color" '
        BEGIN { FS = OFS = "│"; G = "\033[32m"; Y = "\033[33m"; R = "\033[31m"; B = "\033[1m"; D = "\033[2m"; V = "\033[7m"; Z = "\033[0m" }
        function paint(s, col) { return c ? col s Z : s }
        { line[NR] = $0; if (length($0) > w) w = length($0) }
        END {
            sep = line[1]; gsub(/[^│]/, "─", sep); gsub(/│/, "┼", sep)
            while (length(sep) < w) sep = sep "─"
            $0 = line[1]; st = 0
            for (i = 1; i <= NF; i++) if ($i ~ /^ *STATE *$/) st = i
            print paint(line[1], B); print paint(sep, D)
            for (n = 2; n <= NR; n++) { $0 = line[n]; row() }
        }
        function row() {
            # A stopped session (STATE without live): its name in inverse video.
            if (c && st && $st !~ /live/ && match($1, /#[^ ]+/))
                $1 = substr($1, 1, RSTART - 1) V substr($1, RSTART, RLENGTH) Z substr($1, RSTART + RLENGTH)
            for (i = 2; i <= NF; i++) {
                if (match($i, /[0-9]+%/)) {
                    p = substr($i, RSTART, RLENGTH - 1) + 0
                    if (p >= 90) $i = paint($i, R); else if (p >= 70) $i = paint($i, Y); else if (p < 25) $i = paint($i, G)
                } else if (match($i, /\$[0-9.]+\/\$[0-9.]+/)) {
                    split(substr($i, RSTART, RLENGTH), m, "/")    # API credit: $spent/$limit
                    p = substr(m[2], 2) > 0 ? 100 * substr(m[1], 2) / substr(m[2], 2) : 0
                    if (p >= 90) $i = paint($i, R); else if (p >= 70) $i = paint($i, Y); else if (p < 25) $i = paint($i, G)
                } else if ($i ~ /--stop-held/) $i = paint($i, R)
                else if ($i ~ /held/) $i = paint($i, Y)
                else if ($i ~ /^ *live *$/) $i = paint($i, G)
            }
            print
        }'
}

# Minutes → "41m", "3h14m", "2d20h".
dur() {
    local m=$1
    if (( m < 60 )); then echo "${m}m"
    elif (( m < 1440 )); then echo "$((m / 60))h$((m % 60))m"
    else echo "$((m / 1440))d$((m % 1440 / 60))h"; fi
}

# ~/bin/ai-usage -c as JSON, only when it is installed; empty when missing, slow, failing or not JSON.
usage_data() {
    local json=''
    if [[ -x $HOME/bin/ai-usage ]]; then
        json=$(timeout "${MEMEX_USAGE_TIMEOUT:-20}" "$HOME/bin/ai-usage" -c 2>/dev/null || true)
        jq -e 'type == "object"' <<< "$json" >/dev/null 2>&1 || json=''
    fi
    printf '%s' "$json"
}

# Every role with its account, that account's usage and time to reset (cached ai-usage), and its state.
show_roster() {
    local usage_json live='[]' role acct key h hm w wm state hu
    usage_json=$(usage_data)
    command -v agent-bus >/dev/null 2>&1 && live=$(live_agents 2>/dev/null || echo '[]')
    if [[ -n $usage_json ]]; then
        echo 'Roster (.ai-team/roster; usage % used, LEFT = time until the window resets, ~/bin/ai-usage -c):'
    else
        echo 'Roster (.ai-team/roster; no usage: ~/bin/ai-usage is missing or gave nothing):'
    fi
    {
        for role in "${roles[@]}"; do
            acct=${account[$role]}; key=${USAGE_KEY[$acct]:-}; h='-'; w='-'; hm='-'; wm='-'
            if [[ -n $usage_json && -n $key ]]; then
                IFS=$'\t' read -r h hm w wm < <(jq -r --arg k "$key" --arg p "${USAGE_POOL[$acct]:-none}" '.[$k] // {}
                    | (.["5hr"] //= .[$p + "-5h"]) | (.weekly //= .[$p + "-weekly"])    # agy: its gemini pool
                    | [ (.["5hr"][0] // "-"), (.["5hr"][1] // "-"),
                        (if .weekly then .weekly[0] elif .credit then "$\(.credit[0])/$\(.credit[1] // "?")" else "-" end),
                        (.weekly[1] // .credit[2] // "-") ] | map(tostring) | @tsv' <<< "$usage_json" 2>/dev/null \
                    || printf -- '-\t-\t-\t-\n')
                [[ $h =~ ^[0-9]+$ ]] && h="$h%"; [[ $hm =~ ^[0-9]+$ ]] && hm=$(dur "$hm")
                [[ $w =~ ^[0-9]+$ ]] && w="$w%"; [[ $wm =~ ^[0-9]+$ ]] && wm=$(dur "$wm")
            fi
            is_live "$role" "$live" && state=live || state=stopped
            hu=''
            IFS=$'\t' read -r hu _ < <(hold_of "$role") || true
            if [[ -n $hu ]]; then
                [[ $hu == - ]] && hu=held || hu="held → $hu"
                [[ $state == live ]] && state="live, $hu: --stop-held" || state="stopped, $hu"
            fi
            printf '#mmx/%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$role" "$acct" "$h" "$hm" "$w" "$wm" "$state"
        done
    } | table 'AGENT,ACCOUNT,5H,LEFT,WEEK,LEFT,STATE' '3,4,5,6'
}

# A launched session reads its AGENTS.md only when asked, so tell each one once its bus name is live.
role_message() {
    local role=$1
    printf 'Read your role now: .ai-team/%s/AGENTS.md, then the role file it links (.ai-team/%s.md) and every shared rule it links (.ai-team/common.md, README.md). Follow them from now on. If .ai-team/%s/HANDOFF.md (or a handoff-*.md) exists, read it next: it is the context of your previous session; verify the state it describes, continue from it, then delete the file. No reply is needed. Do not start a new task because of this message.' "$role" "$role" "$role"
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

while (($#)); do
    case "$1" in
        --run)
            run=1; shift
            while (($#)) && [[ $1 != -* ]]; do run_roles+=("$1"); shift; done ;;
        --stop-held) stop=1; stop_roles+=(held); shift ;;
        --stop)
            stop=1; shift
            while (($#)) && [[ $1 != -* ]]; do stop_roles+=("$1"); shift; done ;;
        --roles) roles_flag=1; shift ;;
        --hold)
            (($# >= 2)) && [[ $2 != -* ]] || die 64 '--hold takes ROLE|ACCOUNT [UNTIL] [REASON]'
            hold_role=$2; shift 2
            if (($#)) && [[ $1 == - || $1 =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}(T[0-9]{2}:[0-9]{2})?$ ]]; then hold_until=$1; shift
            elif (($#)) && [[ -n $1 && $1 =~ ^([0-9]+d)?([0-9]+h)?([0-9]+m)?$ ]]; then
                # A duration (2d20h, 3h, 45m) becomes the local time it ends, to the minute.
                d=${BASH_REMATCH[1]%d}; h=${BASH_REMATCH[2]%h}; m=${BASH_REMATCH[3]%m}
                hold_until=$(date -d "@$(( $(date +%s) + ${d:-0} * 86400 + ${h:-0} * 3600 + ${m:-0} * 60 + 59 ))" +%FT%R)
                shift
            fi
            if (($#)) && [[ $1 != -* ]]; then hold_reason=$1; shift; fi ;;
        --soft) soft=1; shift ;;
        --fresh) fresh=1; shift ;;
        --unhold)
            (($# >= 2)) && [[ $2 != -* ]] || die 64 '--unhold takes ROLE|ACCOUNT'
            unhold_role=$2; shift 2 ;;
        --hold-full) hold_full=1; shift ;;
        --as)
            (($# >= 2)) && [[ $2 =~ ^[#/a-z0-9-]+=[a-z0-9-]+$ ]] || die 64 '--as takes ROLE=ACCOUNT, e.g. w2=claude-4'
            overrides+=("$2"); shift 2 ;;
        --switch)
            (($# >= 3)) || die 64 '--switch takes ROLE ACCOUNT, e.g. --switch w2 claude-4'
            switch_role=$2; switch_to=$3; shift 3 ;;
        -r|--roster) roster_only=1; shift ;;
        --dry-run) dry_run=1; shift ;;
        --to)
            (($# >= 2)) && [[ -n $2 ]] || die 64 '--to requires a Kitty socket'
            kitty_socket=$2; shift 2 ;;
        -h|--help) need jq; load_roster; usage; printf '\n'; show_roster; exit 0 ;;
        *) echo "start-agents: unknown option: $1" >&2; usage >&2; exit 64 ;;
    esac
done

(( stop + run + (${#switch_role} > 0) + (${#hold_role} > 0) + (${#unhold_role} > 0) <= 1 )) \
    || die 64 '--run, --stop, --switch, --hold and --unhold are exclusive'
(( ! stop || ! (roles_flag || hold_full) )) || die 64 '--stop cannot be combined with --roles or --hold-full'
(( ! soft || ${#hold_role} )) || die 64 '--soft applies to --hold only'
(( ! fresh || run )) || die 64 '--fresh applies to --run only'
(( ${#overrides[@]} == 0 || run )) || die 64 '--as applies to --run only (use --switch to change the roster)'

need jq
load_roster
kitty_args=(@ --to "$kitty_socket")

if (( roster_only )); then show_roster; exit 0; fi

# Nothing from the calling session leaks into the team: a provider key would bill the API, a parent
# launcher's title owner would stop each launcher from decorating its tab, OpenCode settings would
# change the reviewer's model. Launchers set their own (ab-opencode-claude loads its key).
# unset_env applies inside each tab (kitty's own KITTY_* and AB_TAB_TITLE stay); a new Kitty window
# also drops the caller's KITTY_* and AB_TAB_TITLE.
unset_env=(-u AGENT_BUS_TITLE_OWNER -u ANTHROPIC_API_KEY)
while IFS= read -r var; do unset_env+=(-u "$var"); done < <(compgen -e | grep -E '^(OPENCODE|CLAUDE_|CODEX_)')

if (( stop )); then
    need kitty
    [[ -n $kitty_socket ]] || die 69 '--stop requires KITTY_LISTEN_ON or --to KITTY_SOCKET'
    targets=()
    for s in "${stop_roles[@]}"; do
        if [[ $s == held ]]; then
            for r in "${roles[@]}"; do [[ -n $(hold_of "$r") ]] && targets+=("$r"); done
        else
            r=$(role_of "$s") || die 64 "--stop: no role '$s' in the roster (${roles[*]})"
            targets+=("$r")
        fi
    done
    if (( ${#stop_roles[@]} == 0 )); then
        for r in "${roles[@]}"; do [[ $r == "$protected" ]] || targets+=("$r"); done
        printf 'Leaving %s running: name it to stop it.\n' "$protected"
    elif (( ${#targets[@]} == 0 )); then
        echo 'No held roles.'; exit 0
    fi
    close_roles "$(IFS='|'; echo "${targets[*]}")"; exit $?
fi

if [[ -n $hold_role ]]; then
    key=$(role_of "$hold_role" || echo "$hold_role")
    [[ -n ${account[$key]:-} || -n ${ACCOUNT[$key]:-} ]] \
        || die 64 "--hold: '$hold_role' is neither a roster role nor an account (${!ACCOUNT[*]})"
    if [[ $hold_until != - ]]; then
        date -d "${hold_until/T/ }" +%s >/dev/null 2>&1 || die 64 "--hold: bad date '$hold_until'"
        (( $(until_epoch "$hold_until") > $(date +%s) )) || die 64 "--hold: $hold_until is already past"
    fi
    [[ -n ${account[$key]:-} ]] && what="#mmx/$key" || what="account $key"
    hold_write "$key" "$(printf '%s\t%s\t%s\t%s' "$key" "$hold_until" "${hold_reason:--}" "$(date +%FT%R)")"
    [[ $hold_until == - ]] && echo "Held $what until --unhold (${hold_reason:-no reason})." \
        || echo "Held $what until $hold_until (${hold_reason:-no reason})."
    covered=$(hold_roles "$key" | sed 's|^|#mmx/|' | paste -sd' ' -)
    [[ -z ${ACCOUNT[$key]:-} ]] || echo "Roles on $key now: ${covered:-none}."
    live=$(command -v agent-bus >/dev/null 2>&1 && live_agents || echo '[]')
    running=()
    while read -r r; do [[ -n $r ]] && is_live "$r" "$live" && running+=("$r"); done < <(hold_roles "$key")
    if (( ${#running[@]} && soft )); then
        echo "Soft hold: still running $(printf '#mmx/%s ' "${running[@]}")— --stop-held closes them."
    elif (( ${#running[@]} )); then
        need kitty
        [[ -n $kitty_socket ]] || die 69 "running: ${running[*]}; stop them with --stop-held (no Kitty socket here)"
        close_roles "$(IFS='|'; echo "${running[*]}")"
    fi
    exit 0
fi

if [[ -n $unhold_role ]]; then
    key=$(role_of "$unhold_role" || echo "$unhold_role")
    [[ -n ${account[$key]:-} || -n ${ACCOUNT[$key]:-} ]] \
        || die 64 "--unhold: '$unhold_role' is neither a roster role nor an account"
    [[ -n ${account[$key]:-} ]] && what="#mmx/$key" || what="account $key"
    [[ -n $(hold_key "$key") ]] || { echo "$what is not held."; exit 0; }
    hold_write "$key"
    echo "Released $what; the next --run starts its roles (unless held otherwise)."
    exit 0
fi

if (( hold_full )); then
    usage_json=$(usage_data)
    if [[ -z $usage_json ]]; then
        echo 'No usage data (~/bin/ai-usage missing, slow or failing): --hold-full holds nothing.'
    else
        changed=0
        for r in "${roles[@]}"; do
            [[ $r =~ ^(w[0-9]+|w-api|review)$ ]] || continue
            acct=${account[$r]}; key=${USAGE_KEY[$acct]:-}
            [[ -n $key ]] || continue
            # The account's weekly pool (or API credit) by ai-usage priority P: X = do not use (week at its cap,
            # 98% by default, or a reserve account above its early-week cap). Prints "P<TAB>used%<TAB>minutes".
            state=$(jq -r --arg k "$key" --arg p "${USAGE_POOL[$acct]:-}" '
                (.[$k] // {}) as $a
                | ($a[if $p == "" then "weekly" else $p + "-weekly" end]
                   // (if ($a.credit | type) == "array" and ($a.credit[1] // 0) > 0
                       then [(100 * $a.credit[0] / $a.credit[1]), $a.credit[2]] else null end)) as $w
                | [($a[if $p == "" then "week-P" else $p + "-week-P" end] // $a[if $p == "" then "P" else $p + "-P" end] // "?"),
                   (($w // [null])[0] // "?" | tostring), (($w // [null, null])[1] // 60 | tostring)] | @tsv' <<< "$usage_json")
            IFS=$'\t' read -r prio used mins <<< "$state"
            own=$(hold_key "$r")
            if [[ $prio != X ]]; then
                # An automatic hold whose pool is usable again is lifted; manual holds stay.
                if [[ $own == *$'\t'auto:* ]]; then
                    hold_write "$r"; echo "Lifted the automatic hold of $r: $acct is P$prio again."; changed=1
                fi
                continue
            fi
            [[ -z $(hold_of "$r") ]] || continue
            used=${used%.*}
            # Used to the cap: held until the week resets. A reserve cap (it rises during the week): an hour, rechecked.
            [[ $used =~ ^[0-9]+$ ]] && (( used >= ${HOLD_FULL_PCT:-98} )) || mins=60
            [[ $mins =~ ^[0-9]+$ ]] || mins=60
            until=$(date -d "@$(( $(date +%s) + mins * 60 + 59 ))" +%FT%R)
            hold_write "$r" "$(printf '%s\t%s\t%s\t%s' "$r" "$until" "auto: $acct weekly $used% (P X)" "$(date +%FT%R)")"
            echo "Soft-held $r until $until: account $acct weekly $used%, P X."
            changed=1
        done
        (( changed )) || echo 'No change: no worker on a P X account without a hold.'
    fi
    (( run || roles_flag )) || exit 0
fi

if [[ -n $switch_role ]]; then
    need kitty agent-bus
    role=$(role_of "$switch_role") || die 64 "--switch: no role '$switch_role' in the roster"
    to=$switch_to; from=${account[$role]}
    [[ -n ${ACCOUNT[$to]:-} ]] || die 64 "--switch: unknown account '$to' (known: ${!ACCOUNT[*]})"
    [[ $from != "$to" ]] || { echo "#mmx/$role already runs on $to."; exit 0; }
    [[ -z ${FIXED_ACCOUNT[$from]:-} ]] || die 64 "--switch: #mmx/$role is tied to account $from (API-only); hold it instead"
    [[ -z ${FIXED_ACCOUNT[$to]:-} ]] || die 64 "--switch: account $to belongs to its own role only"
    [[ -d $team_dir/$role ]] || die 69 "missing role directory .ai-team/$role"
    handoff=$team_dir/$role/HANDOFF.md
    ids=''
    if is_live "$role" "$(live_agents)"; then
        [[ -n $kitty_socket ]] && kitty "${kitty_args[@]}" ls >/dev/null 2>&1 \
            || die 69 '--switch of a running agent needs a working Kitty socket (KITTY_LISTEN_ON or --to)'
        ids=$(team_windows "$role") || exit 69
        [[ -n $ids ]] || die 69 "#mmx/$role is live but has no window on $kitty_socket; nothing changed."
        while read -r id name; do
            [[ $id != "${KITTY_WINDOW_ID:-}" ]] || die 64 "refusing to switch this script's own session ($name); run it from another tab"
        done <<< "$ids"
        if (( dry_run )); then
            echo "dry-run: ask #mmx/$role for $handoff (topic account-switch-$role), close windows $(cut -d' ' -f1 <<< "$ids" | paste -sd' ' -), roster $from → $to, start on $to"
            exit 0
        fi
        before=$([[ -f $handoff ]] && stat -c %Y "$handoff" || echo 0)
        printf 'Asking #mmx/%s for a handoff (%s → %s), waiting up to %s…\n' "$role" "$from" "$to" "$switch_wait"
        ask="Account switch by Parf: #mmx/$role moves from $from to $to. Your session ends and restarts on $to with \
NO memory of this conversation. Now: start nothing new; stop at a safe boundary; commit owned work; write $handoff \
per common.md \"Task lifecycle and handoff\" (task and plan link, owner, checkout and branch, last commit, uncommitted \
owned changes, checks and results, what is left, blocker, next step, open bus threads with their topic/tag, no \
secrets). Then reply exactly: HANDOFF-READY $handoff. The script closes your tab itself."
        answer=$(owner call --wait="$switch_wait" --topic="account-switch-$role" --body "#mmx/$role" "$ask" 2>&1) \
            || die 75 "#mmx/$role did not answer (${answer:0:300}); nothing changed. Retry, or write $handoff yourself and rerun."
        [[ $answer == *HANDOFF-READY* ]] || die 75 "#mmx/$role answered without HANDOFF-READY: ${answer:0:300}; nothing changed."
        [[ -s $handoff ]] && (( $(stat -c %Y "$handoff") > before )) \
            || die 75 "#mmx/$role claims ready but $handoff is missing or not updated; nothing changed."
        echo "Handoff written: $handoff ($(wc -l < "$handoff") lines)."
        while read -r id name; do
            printf 'Closing %s (window %s)\n' "$name" "$id"
            kitty "${kitty_args[@]}" close-window --match "id:$id"
        done <<< "$ids"
        for _ in $(seq 60); do
            is_live "$role" "$(live_agents)" || break
            sleep 1
        done
        ! is_live "$role" "$(live_agents)" || die 75 "#mmx/$role still has a reader after its tab closed; roster unchanged."
    else
        echo "#mmx/$role is not running: only its roster row changes."
    fi
    if (( dry_run )); then echo "dry-run: roster #mmx/$role $from → $to"; exit 0; fi
    sed -i -E "s/^(${role}[[:space:]]+)${from}([[:space:]])/\1${to}\2/" "$roster_file"
    grep -Eq "^${role}[[:space:]]+${to}[[:space:]]" "$roster_file" \
        || die 70 "roster row for $role was not updated; fix $roster_file by hand"
    echo "Roster: #mmx/$role $from → $to."
    [[ -n $ids ]] || exit 0
    account[$role]=$to
    switch_only=$role
    run=1
fi

if (( ! run && ! roles_flag )); then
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

need agent-bus
agents=$(live_agents)

# The roles this run concerns: the named ones (or the switched one), else the whole team.
targets=()
if [[ -n $switch_only ]]; then
    targets=("$switch_only")
elif ((${#run_roles[@]})); then
    for s in "${run_roles[@]}"; do
        r=$(role_of "$s") || die 64 "--run: no role '$s' in the roster (${roles[*]})"
        [[ " ${targets[*]} " == *" $r "* ]] || targets+=("$r")    # w1 and #mmx/w1 are one role
    done
else
    targets=("${roles[@]}")
fi

show_roster
missing=0
for r in "${targets[@]}"; do is_live "$r" "$agents" || ((missing += 1)); done
printf 'Team roles: %d active, %d missing.\n' "$(( ${#targets[@]} - missing ))" "$missing"

status=0
if (( roles_flag )); then
    active=()
    for r in "${targets[@]}"; do is_live "$r" "$agents" && active+=("$r:#mmx/$r"); done
    if ((${#active[@]} == 0)); then
        echo 'No active team session to tell.'
    else
        tell_roles "${active[@]}" || status=1
    fi
fi
(( run )) || exit "$status"

# Held roles are left alone (a switched role is started regardless: it was running when asked).
start=()
for r in "${targets[@]}"; do
    if is_live "$r" "$agents"; then continue; fi
    hold=$(hold_of "$r")
    if [[ -n $hold && -z $switch_only ]]; then
        IFS=$'\t' read -r hu hwhy <<< "$hold"
        [[ $hu == - ]] && hu='--unhold'
        printf 'Skipping #mmx/%s: held until %s (%s)\n' "$r" "$hu" "$hwhy"
        continue
    fi
    start+=("$r")
done
if ((${#start[@]} == 0)); then
    echo 'Nothing to start: every selected role is active or held.'
    exit "$status"
fi

for r in "${start[@]}"; do
    [[ -f "$team_dir/$r/AGENTS.md" ]] || die 69 "missing role directory/instructions: .ai-team/$r"
done
launchers=$(for r in "${start[@]}"; do read -r l _ <<< "${ACCOUNT[${account[$r]}]}"; echo "$l"; done | sort -u)
# shellcheck disable=SC2086
need kitty $launchers

if (( ! kitty_ready )); then
    [[ -z $switch_only ]] || die 69 "Kitty socket lost during --switch; run --run $switch_only to start the role"
    [[ ${MEMEX_KITTY_BOOTSTRAPPED:-0} != 1 ]] || die 69 'new Kitty did not provide a working socket; check remote control.'
    [[ -n ${DISPLAY:-} || -n ${WAYLAND_DISPLAY:-} ]] || die 69 'no graphical display; run from a desktop session or pass --to.'
    new_socket="unix:${XDG_RUNTIME_DIR:-/tmp}/memex-kitty-$UID"
    echo 'Opening detached Kitty; the team will start inside it.'
    rerun=(--run "${run_roles[@]}")
    for o in "${overrides[@]}"; do rerun+=(--as "$o"); done
    (( roles_flag )) && rerun+=(--roles)
    (( fresh )) && rerun+=(--fresh)
    if (( dry_run )); then act kitty --detach --listen-on "$new_socket" "$team_dir/start-agents.sh" "${rerun[@]}"; exit 0; fi
    exec env "${unset_env[@]}" -u KITTY_LISTEN_ON -u KITTY_WINDOW_ID -u KITTY_PID -u AB_TAB_TITLE \
        MEMEX_KITTY_BOOTSTRAPPED=1 kitty --detach \
        --listen-on "$new_socket" -o allow_remote_control=socket-only \
        -o background_image="$kitty_bg_image" -o background_image_layout=centered \
        --directory "$repo_dir" "$team_dir/start-agents.sh" "${rerun[@]}"
fi

launch_agent() {
    local role=$1 acct=${account[$1]} t=${title[$1]} name="#mmx/$1" launcher_path
    local -a launcher
    read -r -a launcher <<< "${ACCOUNT[$acct]}"
    launcher_path=$(command -v "${launcher[0]}")
    (( fresh )) && launcher+=(--fresh)
    local command=(kitty "${kitty_args[@]}" launch --type=tab
        --tab-title "$t" --title "$t" --cwd "$team_dir/$role"
        --env "AGENT_BUS_NAME=$name"
        --env "AB_ACCOUNT=$acct"
        --env "AB_TAB_TITLE=$t"
        --env "KITTY_LISTEN_ON=$kitty_socket"
        env "${unset_env[@]}" "$launcher_path" "${launcher[@]:1}" --tag "$TAG"
        --descr "${descr[$role]}, account $acct")
    printf 'Starting %s (%s) on %s\n' "$t" "$name" "$acct"
    act "${command[@]}"
    started+=("$role:$name")
}

started=()
for r in "${start[@]}"; do launch_agent "$r"; done
(( ${#started[@]} )) && { tell_roles "${started[@]}" || status=1; }
exit "$status"
