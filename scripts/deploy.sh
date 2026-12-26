#!/usr/bin/env bash
# Instala, compila e reinicia a API e o Image Worker a partir do que está versionado: `deploy.sh api`, `deploy.sh worker` ou os dois.
# O build da API lê o contrato montado em ../openapi-fnbr/dist: rode antes o deploy do openapi-fnbr.
# Rode depois de `git pull --ff-only`: este script não atualiza o repositório, porque o bash lê o arquivo enquanto o executa.
# Ordem: dependências exatas do lockfile -> build -> migrações pendentes -> reinício. Qualquer falha interrompe antes de reiniciar.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="${1:-all}"
case "$TARGET" in all|api|worker) ;; *) echo "Uso: deploy.sh [api|worker]" >&2; exit 2 ;; esac

# A política `allowScripts` do package.json só vale a partir do npm 11.16; antes disso o npm a ignora e roda todos os scripts.
npm_version="$(npm -v)"
node -e 'const [a, b] = process.argv[1].split(".").map(Number); process.exit(a > 11 || (a === 11 && b >= 16) ? 0 : 1)' "$npm_version" \
  || { echo "npm $npm_version é antigo: o deploy exige npm 11.16 ou mais novo (npm install -g npm@11)." >&2; exit 1; }
[ "$TARGET" = worker ] || command -v java >/dev/null || { echo "Java não encontrado: o build da API gera código com o openapi-generator." >&2; exit 1; }
echo "Node $(node -v), npm $npm_version"

if [ "$TARGET" != worker ]; then
echo "========== API =========="
cd "$ROOT/src"
# --include=dev: o build precisa de typescript, redocly e do gerador, mesmo se NODE_ENV=production estiver exportado.
npm ci --include=dev --no-audit --no-fund
npm run build

# Migrações antes de reiniciar: são aditivas e compatíveis com a versão que ainda está no ar.
DB_NAME="$(node -e 'require("dotenv").config(); process.stdout.write(process.env.DB_NAME || "")')"
[ -n "$DB_NAME" ] || { echo "DB_NAME não está definido no .env da API." >&2; exit 1; }
npm run db:migrate -- --confirm="$DB_NAME"

pm2 restart fnbr-api --update-env
fi

if [ "$TARGET" != api ]; then
echo "========== IMAGE WORKER =========="
cd "$ROOT/image-worker"
npm ci --include=dev --no-audit --no-fund
npm run build
pm2 startOrRestart ecosystem.config.cjs --update-env
fi
