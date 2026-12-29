-- Bot da loja do Fortnite (@LojaFortniteBot): espelho da loja, histórico de aparições, avisos, skins que a pessoa tem e previsão.
-- Aditiva e repetível. O token real é gravado pelo painel; até lá o bot fica fora do ar.

UPDATE bot_engine.tb_bot SET is_active = TRUE, status = 'offline', name = 'Loja Fortnite', category = 'Loja Fortnite', updated_at = CURRENT_TIMESTAMP
WHERE id_bot = 'lojafortnite' AND NOT EXISTS (SELECT 1 FROM bot_engine.tb_module WHERE fk_id_bot = 'lojafortnite');

INSERT INTO bot_engine.tb_module (fk_id_bot, code, name, description, icon) VALUES
('lojafortnite', 'loja',     'Loja do Dia',    'Loja de hoje em imagem, seções e consulta de itens',             'ShoppingCart'),
('lojafortnite', 'colecao',  'Skins e Avisos', 'Skins que a pessoa tem e avisos de quando um item volta à loja', 'Star'),
('lojafortnite', 'previsao', 'Previsão',       'Palpites da próxima loja e o placar de acertos',                 'Layers'),
('lojafortnite', 'geral',    'Geral',          'Ajuda, menu inicial e postagem manual da loja',                  'Settings')
ON CONFLICT (fk_id_bot, code) DO NOTHING;

INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, requires_worker, is_ephemeral)
SELECT m.id_module, v.trigger, v.aliases::text[], v.description, v.access, v.worker, v.ephemeral
FROM (VALUES
    ('loja',     '/loja',       '{/shop}',            'Mostra a loja de hoje do Fortnite em imagem',          'community', TRUE,  TRUE),
    ('loja',     '/secoes',     '{}',                 'Navega pelas seções e itens da loja de hoje',          'community', FALSE, TRUE),
    ('loja',     '/item',       '{/buscar,/skin}',    'Consulta um item: preço, última vez e aparições',      'community', TRUE,  TRUE),
    ('colecao',  '/avisos',     '{/alertas}',         'Avisa no privado quando um item voltar à loja',        'community', FALSE, TRUE),
    ('colecao',  '/tenho',      '{/minhasskins}',     'Marca e lista as skins que você tem',                  'community', FALSE, TRUE),
    ('previsao', '/previsao',   '{}',                 'Palpites de skins que podem vir na próxima loja',      'community', TRUE,  TRUE),
    ('previsao', '/placar',     '{/acertos}',         'Quanto a previsão da loja tem acertado',               'community', FALSE, TRUE),
    ('geral',    '/help',       '{/start}',           'Menu inicial e lista de comandos',                     'community', FALSE, TRUE),
    ('geral',    '/postarloja', '{}',                 'Publica a loja de hoje nos destinos configurados',     'admin',     TRUE,  TRUE)
) AS v(module, trigger, aliases, description, access, worker, ephemeral)
JOIN bot_engine.tb_module m ON m.fk_id_bot = 'lojafortnite' AND m.code = v.module
ON CONFLICT (fk_id_module, command_trigger) DO NOTHING;

INSERT INTO economy.tb_supporter_bot (fk_id_bot, commands)
SELECT id_bot, '{/loja}' FROM bot_engine.tb_bot WHERE id_bot = 'lojafortnite'
ON CONFLICT (fk_id_bot) DO NOTHING;

-- Uma linha por dia de loja (o dia é o da origem, em UTC, que vira às 21h de Brasília).
CREATE TABLE IF NOT EXISTS cosmetics.tb_shop_day (
    shop_date   DATE PRIMARY KEY,
    revision    INT NOT NULL DEFAULT 1,                       -- Sobe quando entram itens no meio do dia
    fingerprint CHAR(64) NOT NULL,
    offers      JSONB NOT NULL,
    changed_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    synced_at   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
COMMENT ON TABLE cosmetics.tb_shop_day IS 'Fortnite item shop of each day, as normalized offers.';

CREATE TABLE IF NOT EXISTS cosmetics.tb_shop_history_sync (
    id_sync   SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id_sync = 1),
    windows   INT NOT NULL,
    synced_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
COMMENT ON TABLE cosmetics.tb_shop_history_sync IS 'Last import of the past shop appearances.';

-- Previsão -----------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS cosmetics.tb_shop_model (
    id_model      SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id_model = 1),
    revision      INT NOT NULL,                               -- Outra revisão no código: aprende de novo do histórico
    weights       JSONB NOT NULL,
    trained_until DATE NOT NULL,
    nights        INT NOT NULL,
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
COMMENT ON TABLE cosmetics.tb_shop_model IS 'Weights of the shop prediction, adjusted every night with what really returned.';

CREATE TABLE IF NOT EXISTS cosmetics.tb_shop_prediction (
    shop_date       DATE PRIMARY KEY,
    is_simulated    BOOLEAN NOT NULL DEFAULT FALSE,           -- Refeita sobre o passado, só com o que se sabia no dia
    candidates      INT NOT NULL,
    hits_night      INT,
    returned_night  INT,                                      -- Quantos candidatos voltaram: é o acerto ao acaso
    hits_week       INT,
    returned_week   INT,
    checked_at      TIMESTAMPTZ,
    week_checked_at TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
COMMENT ON TABLE cosmetics.tb_shop_prediction IS 'Predicted returns for each shop day and how many were right.';

CREATE TABLE IF NOT EXISTS cosmetics.tb_shop_prediction_item (
    shop_date      DATE NOT NULL REFERENCES cosmetics.tb_shop_prediction(shop_date) ON DELETE CASCADE,
    position       SMALLINT NOT NULL,
    fk_id_cosmetic INT NOT NULL REFERENCES cosmetics.tb_cosmetic(id_cosmetic) ON DELETE CASCADE,
    probability    REAL NOT NULL,
    days_away      INT NOT NULL,
    returned_on    DATE,
    PRIMARY KEY (shop_date, position)
);

-- O que já saiu em cada destino. `file_status` diz o que houve com o arquivo.
CREATE TABLE IF NOT EXISTS bot_engine.tb_lojafortnite_post_log (
    id_post     BIGSERIAL PRIMARY KEY,
    fk_id_bot   VARCHAR(50) NOT NULL REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    kind        VARCHAR(20) NOT NULL CHECK (kind IN ('shop', 'prediction', 'result')),
    shop_date   DATE NOT NULL,
    revision    INT NOT NULL DEFAULT 1,
    target_key  VARCHAR(120) NOT NULL,
    chat_id     BIGINT NOT NULL,
    message_id  BIGINT,
    file_status VARCHAR(20) CHECK (file_status IN ('message', 'comment', 'fallback', 'failed')),
    posted_at   TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_lojafortnite_post UNIQUE (fk_id_bot, kind, shop_date, revision, target_key)
);
CREATE INDEX IF NOT EXISTS idx_lojafortnite_post_time ON bot_engine.tb_lojafortnite_post_log (fk_id_bot, posted_at DESC);
