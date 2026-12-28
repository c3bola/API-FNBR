-- Bot Rocket League (@LojaRLBot): loja integrada à itemshop.gg, layout desenhado no Fabric,
-- postagem automática por rotação (canal + grupos), histórico, busca e alertas de itens.
-- Aditiva e repetível; o token real é gravado fora do Git por ambiente.

INSERT INTO bot_engine.tb_bot (id_bot, bot_token, name, username, category, theme_color, status, route, icon, sort_order, is_active, config_data)
VALUES (
    'lojarl',
    'TOKEN_LOJARL',
    'Rocket League',
    '@LojaRLBot',
    'Loja Rocket League',
    'blue',
    'offline',
    '/bots/lojarl',
    'ShoppingCart',
    8,
    TRUE,
    jsonb_build_object(
        'autoPostChannel', TRUE,
        'autoPostGroups', TRUE,
        'postAllPages', FALSE
    )
)
ON CONFLICT (id_bot) DO NOTHING;

INSERT INTO bot_engine.tb_module (fk_id_bot, code, name, description, icon) VALUES
('lojarl', 'loja',      'Loja do Dia',          'Loja atual do Rocket League, seções, busca e próximo reset',   'ShoppingCart'),
('lojarl', 'historico', 'Histórico e Rastreio', 'Histórico de lojas por dia e aparições de itens',              'Layers'),
('lojarl', 'alertas',   'Alertas de Itens',     'Lista de itens desejados com aviso automático na rotação',     'Star'),
('lojarl', 'geral',     'Geral',                'Ajuda, menu inicial e postagem manual da loja',                'Settings')
ON CONFLICT (fk_id_bot, code) DO NOTHING;

INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, requires_worker, is_ephemeral)
SELECT m.id_module, v.trigger, v.aliases::text[], v.description, v.access, v.worker, v.ephemeral
FROM (VALUES
    ('loja',      '/loja',       '{/shop,/lojarl}',   'Mostra a loja atual do Rocket League desenhada no Fabric', 'community', TRUE,  TRUE),
    ('loja',      '/secoes',     '{/destaques}',      'Navega pelas seções e itens da loja atual',                'community', FALSE, TRUE),
    ('loja',      '/buscar',     '{/item}',           'Busca um item na loja atual por nome, raridade ou cor',    'community', TRUE,  TRUE),
    ('loja',      '/reset',      '{/proximas}',       'Mostra quando a loja atual expira e seções em breve',      'community', FALSE, TRUE),
    ('historico', '/historico',  '{/dias}',           'Consulta dias anteriores da loja do Rocket League',        'community', FALSE, TRUE),
    ('historico', '/aparicoes',  '{/iteminfo}',       'Mostra o histórico de aparições de um item na loja',       'community', TRUE,  TRUE),
    ('alertas',   '/alertas',    '{/wishlist}',       'Gerencia seus alertas de itens desejados na loja',         'community', FALSE, TRUE),
    ('geral',     '/help',       '{/start}',          'Menu inicial e lista de comandos do bot Rocket League',    'community', FALSE, TRUE),
    ('geral',     '/postarloja', '{}',                'Publica manualmente a loja atual no canal/grupos',         'admin',     TRUE,  FALSE)
) AS v(module, trigger, aliases, description, access, worker, ephemeral)
JOIN bot_engine.tb_module m ON m.fk_id_bot = 'lojarl' AND m.code = v.module
ON CONFLICT (fk_id_module, command_trigger) DO NOTHING;

INSERT INTO bot_engine.tb_notification_category (fk_id_bot, code, name, description, supports_schedule) VALUES
('lojarl', 'daily_shop',  'Loja diária Rocket League', 'Publica a loja automaticamente quando houver rotação.', FALSE),
('lojarl', 'item_alerts', 'Alertas de itens',          'Notifica alertas cadastrados quando itens entram na loja.', FALSE)
ON CONFLICT (fk_id_bot, code) DO NOTHING;

-- Alertas de itens desejados pelos membros
CREATE TABLE IF NOT EXISTS bot_engine.tb_lojarl_alert (
    id_alert SERIAL PRIMARY KEY,
    fk_id_bot VARCHAR(50) NOT NULL DEFAULT 'lojarl' REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    term VARCHAR(80) NOT NULL,
    term_normalized VARCHAR(80) NOT NULL,
    fk_id_comunidade UUID REFERENCES community.tb_comunidade(id_comunidade) ON DELETE SET NULL,
    -- Última loja conferida e o que já combinava nela: só o que entrar depois vira aviso.
    checked_fingerprint VARCHAR(80),
    known_item_keys TEXT[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_lojarl_alert_user_term UNIQUE (fk_id_bot, fk_id_user, term_normalized)
);

CREATE INDEX IF NOT EXISTS idx_lojarl_alert_bot ON bot_engine.tb_lojarl_alert (fk_id_bot);

-- Controle de entregas por rotação (evita duplicar postagem em reinícios do gateway)
CREATE TABLE IF NOT EXISTS bot_engine.tb_lojarl_post_log (
    id_post BIGSERIAL PRIMARY KEY,
    fk_id_bot VARCHAR(50) NOT NULL REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    fingerprint VARCHAR(80) NOT NULL,
    target_key VARCHAR(120) NOT NULL,
    chat_id BIGINT NOT NULL,
    thread_id BIGINT,
    shop_date VARCHAR(20),
    posted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_lojarl_post_dedup UNIQUE (fk_id_bot, fingerprint, target_key)
);

CREATE INDEX IF NOT EXISTS idx_lojarl_post_bot_time ON bot_engine.tb_lojarl_post_log (fk_id_bot, posted_at DESC);
