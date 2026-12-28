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

# O build apaga o dist. Se algo falhar até o reinício, volta o que está no ar: um reinício do PM2 não pode encontrar a pasta vazia.
previous="$(mktemp -d)"
for folder in dist contract; do if [ -d "$folder" ]; then cp -a "$folder" "$previous/"; fi; done
restore() {
  for folder in dist contract; do
    if [ -d "$previous/$folder" ]; then rm -rf "${ROOT:?}/src/${folder:?}"; cp -a "$previous/$folder" "$ROOT/src/"; fi
  done
  rm -rf "${previous:?}"
  echo "O deploy da API falhou antes do reinício: a versão anterior continua no ar." >&2
}
trap restore EXIT
npm run build

# Migrações antes de reiniciar: são aditivas e compatíveis com a versão que ainda está no ar.
DB_NAME="$(node -e 'require("dotenv").config(); process.stdout.write(process.env.DB_NAME || "")')"
[ -n "$DB_NAME" ] || { echo "DB_NAME não está definido no .env da API." >&2; exit 1; }
npm run db:migrate -- --confirm="$DB_NAME"

trap - EXIT
rm -rf "${previous:?}"
pm2 restart fnbr-api --update-env

# Só termina bem se a nova versão responder: o gateway, o painel e os sites são publicados depois dela.
PORT="$(node -e '
  require("dotenv").config({ quiet: true });
  const list = require("child_process").execSync("pm2 jlist", { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const app = JSON.parse(list.slice(list.indexOf("[{"))).find((item) => item.name === "fnbr-api");
  process.stdout.write(String(app?.pm2_env?.PORT || process.env.PORT || 3000));')"
for attempt in $(seq 1 30); do
  if curl -fsS -m 5 -o /dev/null "http://127.0.0.1:$PORT/health" 2>/dev/null; then echo "API respondendo na porta $PORT."; break; fi
  [ "$attempt" -lt 30 ] || { echo "A API não respondeu em http://127.0.0.1:$PORT/health." >&2; pm2 logs fnbr-api --lines 40 --nostream >&2; exit 1; }
  sleep 2
done
fi

if [ "$TARGET" != api ]; then
echo "========== IMAGE WORKER =========="
cd "$ROOT/image-worker"
npm ci --include=dev --no-audit --no-fund
npm run build
pm2 startOrRestart ecosystem.config.cjs --update-env
fi
