#!/bin/zsh
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null || ! node -e 'process.exit(Number(process.versions.node.split(".")[0])>=24?0:1)'; then
  echo 'Open Terminal with Node 24 available, then run node modules/deployment/desktop/run.mjs --review from the Astra checkout.'
  exit 1
fi
node run.mjs --review
result=$?
read -r 'reply?Press Return to close.'
exit "$result"
