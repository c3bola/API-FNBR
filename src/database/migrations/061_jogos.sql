-- Jogos do Elementário: corrida infinita, pontos, loja de moedas do FortCards e o comando /games do FortMe. Aditiva e repetível.

CREATE TABLE IF NOT EXISTS gamification.tb_game (
    code VARCHAR(30) PRIMARY KEY,
    title VARCHAR(80) NOT NULL,
    description VARCHAR(600) NOT NULL DEFAULT '',
    image_url TEXT,                         -- Nulo: a capa que vem com a API
    is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    display_order INT NOT NULL DEFAULT 0,
    config JSONB NOT NULL DEFAULT '{}',     -- `games.config.ts`; o que faltar vale o original
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
COMMENT ON COLUMN gamification.tb_game.is_enabled IS 'Desligado, só os administradores jogam, para testar.';

-- As regras com que cada partida foi jogada: a conferência precisa das mesmas, mesmo depois de o painel mudar os ajustes.
CREATE TABLE IF NOT EXISTS gamification.tb_game_rules (
    hash CHAR(64) PRIMARY KEY,
    rules JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS gamification.tb_game_player (
    fk_id_user UUID PRIMARY KEY REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    points INT NOT NULL DEFAULT 0,          -- Pode ficar negativo quando a equipe recusa uma partida cujos pontos já foram gastos
    is_blocked BOOLEAN NOT NULL DEFAULT FALSE,
    blocked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS gamification.tb_game_run (
    id_run UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    fk_game VARCHAR(30) NOT NULL REFERENCES gamification.tb_game(code) ON DELETE CASCADE,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    seed BIGINT NOT NULL,
    fk_rules CHAR(64) NOT NULL REFERENCES gamification.tb_game_rules(hash),
    engine_revision INT NOT NULL,
    status VARCHAR(10) NOT NULL DEFAULT 'playing' CHECK (status IN ('playing', 'approved', 'review', 'rejected', 'abandoned', 'erased')),
    inputs INT[],                           -- Instantes em que o toque mudou; nulo depois de 30 dias
    checkpoints JSONB NOT NULL DEFAULT '[]',
    ticks INT,
    claimed_score INT,                      -- O que o navegador disse
    score INT,                              -- O que a API calculou
    metres INT,
    coins INT,
    captured INT[],
    points INT NOT NULL DEFAULT 0,          -- Pontos da loja que a partida vale, já com os limites
    reasons JSONB NOT NULL DEFAULT '[]',
    note VARCHAR(300),
    fk_id_author UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    decided_at TIMESTAMPTZ,
    started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_game_run_user ON gamification.tb_game_run (fk_id_user, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_game_run_ranking ON gamification.tb_game_run (fk_game, score DESC) WHERE status = 'approved';
CREATE INDEX IF NOT EXISTS idx_game_run_status ON gamification.tb_game_run (status, finished_at DESC) WHERE status IN ('review', 'rejected');
CREATE UNIQUE INDEX IF NOT EXISTS uk_game_run_playing ON gamification.tb_game_run (fk_id_user) WHERE status = 'playing';

CREATE TABLE IF NOT EXISTS gamification.tb_game_purchase (
    id_purchase BIGSERIAL PRIMARY KEY,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    coin VARCHAR(10) NOT NULL CHECK (coin IN ('coupon', 'star', 'vbuck')),
    amount INT NOT NULL CHECK (amount > 0),
    price INT NOT NULL CHECK (price > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_game_purchase_user ON gamification.tb_game_purchase (fk_id_user, created_at DESC);

INSERT INTO gamification.tb_game (code, title, description, display_order) VALUES
('infinito', 'Corrida Infinita', 'Corra pelas ilhas flutuantes, desvie dos obstáculos e capture os elementais: cada um dá um poder diferente. Os pontos viram cupons, estrelas e V-Bucks do FortCards.', 1)
ON CONFLICT (code) DO NOTHING;

-- Moedas trocadas por pontos dos jogos.
ALTER TABLE gamification.tb_fortcards_statement DROP CONSTRAINT IF EXISTS tb_fortcards_statement_origin_check;
ALTER TABLE gamification.tb_fortcards_statement ADD CONSTRAINT tb_fortcards_statement_origin_check
    CHECK (origin IN ('start', 'free', 'card', 'daily', 'quest', 'bonus', 'shop', 'reset', 'left', 'back', 'fix', 'game'));

INSERT INTO iam.tb_permission (code, label, section, route, icon, sort_order, category, description) VALUES
('games.manage', 'Jogos', 'COMUNIDADE', '/jogos', 'Gamepad2', 76, 'community_mgmt', 'Jogos do Elementário: ajustes, imagens e sons, loja de pontos e partidas suspeitas')
ON CONFLICT (code) DO NOTHING;
INSERT INTO iam.tb_role_permission (fk_id_role, fk_id_permission)
SELECT r.id_role, p.id_permission FROM iam.tb_role r CROSS JOIN iam.tb_permission p WHERE r.is_admin AND p.code = 'games.manage'
ON CONFLICT DO NOTHING;

-- O convite para jogar é para o grupo, então a resposta nasce pública.
INSERT INTO bot_engine.tb_module (fk_id_bot, code, name, description, status)
SELECT b.id_bot, 'jogos', 'Jogos', 'Jogos do Elementário', 'active' FROM bot_engine.tb_bot b WHERE b.category = 'Engajamento'
ON CONFLICT DO NOTHING;
INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, min_access_level, requires_worker, is_ephemeral)
SELECT m.id_module, '/games', ARRAY['/jogos', '/jogar']::text[], 'Mostra os jogos do Elementário', 'community', 'community', FALSE, FALSE
FROM bot_engine.tb_bot b JOIN bot_engine.tb_module m ON m.fk_id_bot = b.id_bot AND m.code = 'jogos'
WHERE b.category = 'Engajamento'
ON CONFLICT (fk_id_module, command_trigger) DO NOTHING;
