# FNBR Image Worker

Processo separado que desenha os cards e mosaicos do FortMe. Ele reserva os jobs em `gamification.tb_fortme_async_job`, desenha o modelo criado no
editor do painel e envia a imagem ao `bot_gateway`, que a entrega no Telegram.

## Instalação no Ubuntu 22.04 (ARM64)

O pacote `canvas` já traz binários para Linux ARM64. Se a instalação tentar compilar, instale antes as bibliotecas do Cairo:

```bash
sudo apt-get install -y build-essential pkg-config libcairo2-dev libpango1.0-dev libjpeg-dev libgif-dev librsvg2-dev
```

```bash
cp .env.example .env   # preencha banco, API_ORIGIN, GATEWAY_URL e GATEWAY_SECRET
npm ci
npm run build
pm2 start ecosystem.config.cjs && pm2 save
```

## Como um job anda

1. A API cria o job como `queued`, com os dados já resolvidos.
2. O worker reserva o job (`FOR UPDATE SKIP LOCKED` e prazo em `lease_expires_at`) e o marca como `processing`. Se o processo cair, a reserva vence e
   outro ciclo retoma o trabalho.
3. Com a imagem pronta, o job passa a `ready` e ela segue em `multipart/form-data` para `POST /internal/fortme/delivery`.
4. O gateway envia ao Telegram e avisa a API, que marca `delivered` e guarda o `file_id` para os próximos pedidos.
5. Falhas são repetidas com espera crescente até `max_attempts`. Na última, o job vira `failed` e o gateway avisa a pessoa.

## Modelos

- Textos ligados a um campo recebem o valor do job. O texto de exemplo do editor define quantas linhas cabem: valores maiores diminuem a fonte.
- Imagens fixas usam `asset://<id>`. Imagens ligadas a um campo guardam só a caixa; `imageFit` diz como a arte a ocupa.
- Se uma fonte do modelo não estiver instalada, a Lilita One entra no lugar.
- Barlow Condensed e Lato, das páginas do álbum ilustrado, são livres (OFL) e ficam em `assets/fonts/`.
- A Burbank é a fonte padrão dos modelos. O worker a procura em `assets/fonts/Burbank.ttf` e, depois, nas pastas de fontes do sistema (`/usr/share/fonts`, `/usr/local/share/fonts`, `~/.fonts`, `~/.local/share/fonts`), em um arquivo `.ttf` ou `.otf` com nome começado por `burbank` ou `burbark`. Reinicie o worker depois de instalar.

Ao mudar o modo de desenhar, aumente `RENDERER_REVISION` em `src/src/modules/fortme/fortme.jobs.ts`, para que as imagens antigas não sejam reaproveitadas.
