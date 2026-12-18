#!/usr/bin/env bash
# Compatible with the Bash 3.2 shipped on macOS. Never source a dotenv file.
set -euo pipefail
# Report a launcher error on stderr and stop before later setup steps run.
#
# @example
# Input: die "Missing project"
# Output: Prints NuShop: Missing project and exits 1.
#
# @example
# Input: die "Invalid port"
# Output: Prints NuShop: Invalid port and exits 1.
die() { printf 'NuShop: %s\n' "$*" >&2; exit 1; }
# Print supported options without starting containers. The caller decides whether to continue or
# exit.
#
# @example
# Input: usage during a help request
# Output: Writes the launcher syntax and available flags.
#
# @example
# Input: usage redirected to a file
# Output: Writes the same help text into the redirected output.
usage() {
  cat <<'USAGE'
Usage: bash start.sh [--auth auto|adc|key|local] [--project ID] [--adc-file PATH]
                     [--port PORT] [--no-open] [--check] [--stop]
--check validates Compose and authentication settings without starting Docker.
--stop removes the NuShop Compose container and network.
USAGE
}

auth=auto
check=no
stop=no
open_browser=yes
adc_file=${NUSHOP_ADC_FILE:-}
while (( $# )); do
  case "$1" in
    --auth|--project|--adc-file|--port)
      [[ -n ${2:-} && $2 != --* ]] || die "$1 needs a value"
      case "$1" in
        --auth) auth=$2 ;;
        --project) export GOOGLE_CLOUD_PROJECT="$2" ;;
        --adc-file) adc_file=$2 ;;
        --port)
          [[ $2 =~ ^[1-9][0-9]{0,4}$ ]] && (( $2 <= 65535 )) || die 'Port must be 1–65535'
          export PORT="$2" ;;
      esac
      shift 2 ;;
    --check) check=yes; shift ;;
    --stop) stop=yes; shift ;;
    --no-open) open_browser=no; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "Unknown option: $1" ;;
  esac
done
case "$auth" in auto|adc|key|local) ;; *) die 'Expected auto, adc, key or local' ;; esac
if [[ -n $adc_file && $adc_file != /* ]]; then adc_file="$PWD/$adc_file"; fi
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
command -v docker >/dev/null || die 'Install Docker Desktop or Docker Engine with Compose v2.'
docker compose version >/dev/null || die 'Docker Compose v2 is required.'
compose=(docker compose -f compose.yaml)
if [[ $stop == yes ]]; then exec "${compose[@]}" down; fi
if [[ ! -e .env && $check == no ]]; then
  (umask 077; set -C; cat .env.example > .env)
fi

# Read only presence flags and the published port. Keep secrets out of output and argv.
flags=$("${compose[@]}" config | awk '
  $1 == "GEMINI_API_KEY:" && $2 != "\"\"" && NF > 1 { key=1 }
  $1 == "GOOGLE_CLOUD_PROJECT:" && $2 != "\"\"" && NF > 1 { project=1 }
  $1 == "published:" { port=$2; gsub(/"/, "", port) }
  END { print key+0, project+0, port }
')
read -r has_key has_project port <<< "$flags"
[[ $port =~ ^[1-9][0-9]{0,4}$ ]] && (( port <= 65535 )) || die 'Check PORT in .env'
if [[ $auth == auto ]]; then
  if [[ $has_key == 1 ]]; then auth=key
  elif [[ $has_project == 1 ]]; then auth=adc
  else auth=local; fi
fi
case "$auth" in
  adc)
    [[ $has_project == 1 ]] || die 'Set GOOGLE_CLOUD_PROJECT in .env or supply --project ID.'
    adc_file=${adc_file:-${CLOUDSDK_CONFIG:-${XDG_CONFIG_HOME:-$HOME/.config}/gcloud}/application_default_credentials.json}
    [[ -f $adc_file && -r $adc_file ]] || die 'Run gcloud auth application-default login or supply --adc-file PATH.'
    export NUSHOP_ADC_FILE="$adc_file"
    if [[ $(uname -s) == Linux && $(id -u) != 0 ]]; then
      export NUSHOP_ADC_USER="$(id -u):$(id -g)"
    fi
    compose+=(-f compose.adc.yaml) ;;
  key)
    [[ $has_key == 1 ]] || die 'Set GEMINI_API_KEY in .env before running --auth key.' ;;
  local)
    export GEMINI_API_KEY='' GOOGLE_CLOUD_PROJECT='' HELP_RETRIEVAL_MODE=full
    echo 'Local demo only. Try the exact title: Loom & Co Sequin Maxi Dress' ;;
esac
"${compose[@]}" config --quiet
echo "Compose validated. Mode $auth. Host port $port."
if [[ $check == yes ]]; then exit 0; fi
command -v curl >/dev/null || die 'Install curl for the startup checks.'
docker info >/dev/null || die 'Start Docker and verify that docker info works.'
"${compose[@]}" up --build --detach --wait --wait-timeout 120
url="http://127.0.0.1:$port"
# Fetch a local endpoint for startup checks. Bypass proxies and bound the request to ten seconds
# so a stalled server cannot block setup indefinitely.
#
# @example
# Input: fetch /health on a healthy server
# Output: Writes the JSON health response to stdout.
#
# @example
# Input: fetch /missing returning HTTP 404
# Output: curl returns a nonzero status without printing a success body.
fetch() { curl --noproxy '*' -fsS --max-time 10 "$url$1"; }
health=$(fetch /health)
[[ $health == *'"status":"ok"'* ]] || die 'Health check failed.'
html=$(fetch /)
[[ $html == *'/assets/app.js'* ]] || die 'React entry page missing.'
fetch /assets/app.js >/dev/null
fetch /assets/app.css >/dev/null
echo "NuShop is ready at $url. Stop with bash start.sh --stop"
if [[ $open_browser == yes ]]; then
  if [[ $(uname -s) == Darwin ]]; then
    open "$url" || echo "Open $url in a browser."
  elif [[ -n ${DISPLAY:-}${WAYLAND_DISPLAY:-} ]] && command -v xdg-open >/dev/null; then
    xdg-open "$url" >/dev/null 2>&1 &
  fi
fi
