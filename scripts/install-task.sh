#!/usr/bin/env bash
# Adds a "Kiro Mobile Bridge" task (runOn: folderOpen) to a project's .vscode/tasks.json.
# Usage: scripts/install-task.sh /path/to/project [more projects...]
# Refuses to touch an existing tasks.json (merge it by hand, a sample is printed).
set -eu

SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
START="$SCRIPT_DIR/start-bridge.sh"
chmod +x "$START"

[ $# -ge 1 ] || { echo "Uso: $0 /caminho/do/projeto [...]"; exit 1; }

TASK=$(cat <<EOF
{
  "version": "2.0.0",
  "tasks": [
    {
      "label": "Kiro Mobile Bridge",
      "type": "shell",
      "command": "$START",
      "runOptions": { "runOn": "folderOpen" },
      "isBackground": true,
      "problemMatcher": [],
      "presentation": {
        "reveal": "always",
        "panel": "dedicated",
        "focus": false,
        "close": false,
        "showReuseMessage": false
      }
    }
  ]
}
EOF
)

for dir in "$@"; do
  [ -d "$dir" ] || { echo "Pasta não existe: $dir"; continue; }
  f="$dir/.vscode/tasks.json"
  if [ -e "$f" ]; then
    echo "Já existe $f. Não alterei. Adicione manualmente a tarefa:"; echo "$TASK"; continue
  fi
  mkdir -p "$dir/.vscode"
  printf '%s\n' "$TASK" > "$f"
  echo "Criado: $f"
done
