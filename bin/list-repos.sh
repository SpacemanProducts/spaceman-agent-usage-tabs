#!/bin/bash
# List recent git repos, last used first, one path per line, deduplicated.
# Shares its state and helpers with the folder picker via folders.sh.
HERE=$(dirname "$(readlink -f "$0")")
source "$HERE/folders.sh"
last=""; [[ -f $state ]] && last=$(<"$state")
{ is_repo "$last" && echo "$last"; recent_repos; } | awk 'NF && !seen[$0]++'
