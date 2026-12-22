-- Base de conhecimento: modos, estandartes e notícias da Fortnite-API ao lado do catálogo de cosméticos, e o registro das
-- sincronizações (diária às 00:01 UTC ou pedida no painel). Guarda só metadados e endereços; a imagem só vira arquivo
-- próprio quando alguém a escolhe na biblioteca. Aditiva e repetível; a versão anterior da API ignora estas tabelas.

-- Modos de jogo (/v1/playlists). A origem só tem arte para parte deles.
CREATE TABLE IF NOT EXISTS cosmetics.tb_playlist (
    id_playlist SERIAL PRIMARY KEY,
    game_id VARCHAR(150) NOT NULL UNIQUE,
    name VARCHAR(200),
    sub_name VARCHAR(200),
    description TEXT,
    game_type VARCHAR(100),
    is_limited_time BOOLEAN NOT NULL DEFAULT FALSE,
    is_tournament BOOLEAN NOT NULL DEFAULT FALSE,
    showcase_url TEXT,
    mission_icon_url TEXT,
    added_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_playlist_showcase ON cosmetics.tb_playlist (name) WHERE showcase_url IS NOT NULL;

-- Ícones de estandarte (/v1/banners).
CREATE TABLE IF NOT EXISTS cosmetics.tb_banner (
    id_banner SERIAL PRIMARY KEY,
    game_id VARCHAR(150) NOT NULL UNIQUE,
    dev_name VARCHAR(150),
    name VARCHAR(200),
    description TEXT,
    category VARCHAR(50),
    intro_chapter SMALLINT,
    intro_season VARCHAR(20),
    icon_url TEXT,
    small_icon_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Notícias do jogo (/v2/news). A origem só mostra as atuais: cada sincronização acrescenta as novas, e o histórico fica aqui.
CREATE TABLE IF NOT EXISTS cosmetics.tb_news_item (
    id_news SERIAL PRIMARY KEY,
    mode VARCHAR(10) NOT NULL CHECK (mode IN ('br', 'stw')),
    source_key VARCHAR(100) NOT NULL,
    title VARCHAR(300),
    tab_title VARCHAR(300),
    body TEXT,
    image_url TEXT,
    tile_image_url TEXT,
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_news_item UNIQUE (mode, source_key)
);
CREATE INDEX IF NOT EXISTS idx_news_item_seen ON cosmetics.tb_news_item (first_seen_at DESC);

-- Uma linha por sincronização. Só uma pode estar em andamento: o índice parcial impede duas ao mesmo tempo.
CREATE TABLE IF NOT EXISTS cosmetics.tb_knowledge_sync_run (
    id_run SERIAL PRIMARY KEY,
    origin VARCHAR(20) NOT NULL CHECK (origin IN ('schedule', 'manual')),
    language VARCHAR(10) NOT NULL,
    sources TEXT[] NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'success', 'partial', 'failed')),
    results JSONB NOT NULL DEFAULT '{}'::jsonb,
    error TEXT,
    fk_id_user UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    finished_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uk_knowledge_sync_running ON cosmetics.tb_knowledge_sync_run ((TRUE)) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS idx_knowledge_sync_started ON cosmetics.tb_knowledge_sync_run (started_at DESC);

-- Tela Ferramentas → Base de conhecimento.
INSERT INTO iam.tb_permission (code, label, section, route, icon, sort_order, category, description)
VALUES ('tools.knowledge', 'Base de conhecimento', 'FERRAMENTAS', '/ferramentas/base-de-conhecimento', 'Box', 82, 'tools',
        'Sincronização da base local com a Fortnite-API: cosméticos, modos, estandartes e notícias')
ON CONFLICT (code) DO NOTHING;

INSERT INTO iam.tb_role_permission (fk_id_role, fk_id_permission)
SELECT r.id_role, p.id_permission FROM iam.tb_role r CROSS JOIN iam.tb_permission p
WHERE r.is_admin AND p.code = 'tools.knowledge'
ON CONFLICT DO NOTHING;
