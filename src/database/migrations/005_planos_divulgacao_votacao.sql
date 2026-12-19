-- Planos do Clubinho com cotas de divulgação, pedidos de divulgação e votação de banimento. Aditiva e repetível.

-- ------------------------------------------------------------------------------
-- Planos
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS economy.tb_club_plan (
    id_plan SERIAL PRIMARY KEY,
    code VARCHAR(30) NOT NULL UNIQUE,
    name VARCHAR(60) NOT NULL,
    is_default BOOLEAN NOT NULL DEFAULT FALSE, -- Plano de quem assina sem escolher outro. O preço dele é o valor base do caixa
    is_active BOOLEAN NOT NULL DEFAULT TRUE,   -- Desligado: não aceita novas assinaturas
    sort_order INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uk_club_plan_default ON economy.tb_club_plan (is_default) WHERE is_default;

-- Uma versão nunca é alterada: editar o plano cria outra, e a assinatura aponta para a que contratou.
CREATE TABLE IF NOT EXISTS economy.tb_club_plan_version (
    id_plan_version SERIAL PRIMARY KEY,
    fk_id_plan INT NOT NULL REFERENCES economy.tb_club_plan(id_plan) ON DELETE RESTRICT,
    version INT NOT NULL,
    monthly_price NUMERIC(10,2) CHECK (monthly_price > 0), -- NULL = ainda não definido
    group_quota INT NOT NULL DEFAULT 0 CHECK (group_quota BETWEEN 0 AND 1000),     -- Divulgações nos grupos por ciclo, somando todos os grupos
    channel_quota INT NOT NULL DEFAULT 0 CHECK (channel_quota BETWEEN 0 AND 1000), -- Divulgações no canal de notícias por ciclo
    cycle_days INT NOT NULL DEFAULT 30 CHECK (cycle_days BETWEEN 1 AND 366),
    benefits JSONB NOT NULL DEFAULT '{}'::jsonb, -- Benefícios do plano, por chave (ausente = tem)
    fk_id_created_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_club_plan_version UNIQUE (fk_id_plan, version)
);

ALTER TABLE economy.tb_subscription ADD COLUMN IF NOT EXISTS fk_id_plan_version INT REFERENCES economy.tb_club_plan_version(id_plan_version) ON DELETE RESTRICT;
ALTER TABLE economy.tb_subscription_transaction ADD COLUMN IF NOT EXISTS fk_id_plan_version INT REFERENCES economy.tb_club_plan_version(id_plan_version) ON DELETE RESTRICT;

INSERT INTO economy.tb_club_plan (code, name, is_default, sort_order) VALUES
    ('simples', 'Simples', TRUE, 1), ('elite', 'Elite', FALSE, 2), ('lendas', 'Lendas', FALSE, 3), ('surreal', 'Surreal', FALSE, 4)
ON CONFLICT (code) DO NOTHING;

INSERT INTO economy.tb_club_plan_version (fk_id_plan, version, monthly_price, group_quota, channel_quota)
SELECT p.id_plan, 1, CASE WHEN p.is_default THEN (SELECT base_value FROM economy.tb_cash_config) END, v.grupos, v.canal
FROM economy.tb_club_plan p JOIN (VALUES ('simples', 0, 0), ('elite', 3, 0), ('lendas', 6, 0), ('surreal', 12, 1)) v(code, grupos, canal) ON v.code = p.code
WHERE NOT EXISTS (SELECT 1 FROM economy.tb_club_plan_version x WHERE x.fk_id_plan = p.id_plan);

-- Quem já assina fica no plano simples, que mantém os direitos de hoje. Os pagamentos antigos não mudam.
UPDATE economy.tb_subscription SET fk_id_plan_version = (
    SELECT v.id_plan_version FROM economy.tb_club_plan_version v JOIN economy.tb_club_plan p ON p.id_plan = v.fk_id_plan
    WHERE p.is_default ORDER BY v.version DESC LIMIT 1)
WHERE status = 'active' AND fk_id_plan_version IS NULL;

-- Trocas de plano e benefícios ligados ou desligados para uma pessoa, com quem fez.
CREATE TABLE IF NOT EXISTS economy.tb_club_change (
    id_change BIGSERIAL PRIMARY KEY,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    kind VARCHAR(20) NOT NULL CHECK (kind IN ('plan', 'benefit')),
    item VARCHAR(60) NOT NULL,              -- Chave do benefício ou nome do plano
    is_active BOOLEAN,                      -- Só para benefícios
    reason VARCHAR(300),
    fk_id_changed_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_club_change_user ON economy.tb_club_change (fk_id_user, created_at DESC);

-- ------------------------------------------------------------------------------
-- Divulgações
-- ------------------------------------------------------------------------------
-- Cada linha é uma unidade da cota. Ocupam o saldo: reserved, in_review, publishing, uncertain e consumed.
CREATE TABLE IF NOT EXISTS economy.tb_promotion (
    id_promotion UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    kind VARCHAR(10) NOT NULL CHECK (kind IN ('group', 'channel')),
    status VARCHAR(12) NOT NULL DEFAULT 'reserved' CHECK (status IN (
        'reserved', 'in_review', 'publishing', 'uncertain', 'consumed', 'released', 'rejected', 'expired')),
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_subscription INT NOT NULL REFERENCES economy.tb_subscription(id_subscription) ON DELETE CASCADE,
    fk_id_plan_version INT NOT NULL REFERENCES economy.tb_club_plan_version(id_plan_version) ON DELETE RESTRICT,
    fk_id_bot VARCHAR(50) REFERENCES bot_engine.tb_bot(id_bot) ON DELETE SET NULL,
    fk_id_comunidade UUID REFERENCES community.tb_comunidade(id_comunidade) ON DELETE SET NULL, -- Só nas de grupo
    chat_id BIGINT NOT NULL,                -- Mensagem original
    message_id BIGINT NOT NULL,
    telegram_file_id TEXT,                  -- Versão congelada do pedido para o canal
    caption TEXT,
    caption_entities JSONB,
    review_chat_id BIGINT,                  -- Pedido no grupo de atendimento
    review_thread_id BIGINT,
    review_message_id BIGINT,
    fk_id_decided_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    decided_at TIMESTAMPTZ,
    reason VARCHAR(300),                    -- Motivo da recusa ou da falha
    published_chat_id BIGINT,
    published_message_id BIGINT,
    expires_at TIMESTAMPTZ,                 -- Prazo de análise
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_promotion_message UNIQUE (chat_id, message_id) -- A mesma mensagem conta uma vez, mesmo vista por dois bots
);
CREATE INDEX IF NOT EXISTS idx_promotion_subscription ON economy.tb_promotion (fk_id_subscription, kind, created_at);
CREATE INDEX IF NOT EXISTS idx_promotion_pending ON economy.tb_promotion (fk_id_bot, updated_at) WHERE status IN ('reserved', 'in_review', 'publishing', 'uncertain');

INSERT INTO community.tb_ticket_type (code, name, sort_order) VALUES ('divulgacao', 'Divulgação', 5) ON CONFLICT (code) DO NOTHING;

-- O programa de parceiros terminou. O histórico fica em tb_partner e tb_partner_post; o comando passa a mostrar o saldo do plano.
UPDATE bot_engine.tb_module SET name = 'Divulgação', description = 'Divulgações dos membros do Clubinho nos grupos e no canal', icon = 'Megaphone'
WHERE fk_id_bot = 'guardaoi' AND code = 'parceiros' AND name = 'Parceiros';
UPDATE bot_engine.tb_command c SET command_trigger = '/divulgar', aliases = ARRAY(SELECT DISTINCT UNNEST(c.aliases || '{/parceiro}'::text[])),
       description = 'Como divulgar e quanto resta no seu plano', updated_at = NOW()
FROM bot_engine.tb_module m
WHERE m.id_module = c.fk_id_module AND m.code = 'parceiros' AND c.command_trigger = '/parceiro' AND NOT c.is_custom;

-- ------------------------------------------------------------------------------
-- Votação de banimento
-- ------------------------------------------------------------------------------
ALTER TABLE community.tb_moderation_action DROP CONSTRAINT IF EXISTS tb_moderation_action_source_check;
ALTER TABLE community.tb_moderation_action ADD CONSTRAINT tb_moderation_action_source_check CHECK (source IN (
    'manual', 'panel', 'auto-warn', 'auto-ban-blacklist', 'auto-detection', 'auto-ban-elsewhere', 'rules', 'vip-vote'));

CREATE TABLE IF NOT EXISTS community.tb_ban_vote (
    id_vote VARCHAR(12) PRIMARY KEY DEFAULT SUBSTRING(REPLACE(public.uuid_generate_v4()::text, '-', '') FROM 1 FOR 12), -- Cabe no botão
    fk_id_bot VARCHAR(50) NOT NULL REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    fk_id_comunidade UUID NOT NULL REFERENCES community.tb_comunidade(id_comunidade) ON DELETE CASCADE,
    fk_id_author UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_target UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    message_id BIGINT NOT NULL,             -- Mensagem denunciada
    message_text VARCHAR(500),
    votes_required INT NOT NULL CHECK (votes_required >= 3), -- Além de quem pediu
    status VARCHAR(12) NOT NULL DEFAULT 'opening' CHECK (status IN (
        'opening', 'open', 'executing', 'approved', 'failed', 'expired', 'vetoed', 'cancelled')),
    expires_at TIMESTAMPTZ NOT NULL,
    restriction_active BOOLEAN NOT NULL DEFAULT FALSE, -- Silêncio aplicado por esta votação e ainda não desfeito
    prior_permissions JSONB,                -- Restrição que a pessoa já tinha, para devolver no fim
    topic_chat_id BIGINT,
    topic_thread_id BIGINT,
    topic_message_id BIGINT,
    fk_id_action UUID REFERENCES community.tb_moderation_action(id_action) ON DELETE SET NULL,
    fk_id_closed_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    close_reason VARCHAR(300),
    closed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uk_ban_vote_open ON community.tb_ban_vote (fk_id_comunidade, fk_id_target) WHERE status IN ('opening', 'open', 'executing');
CREATE INDEX IF NOT EXISTS idx_ban_vote_author ON community.tb_ban_vote (fk_id_author, created_at DESC);

CREATE TABLE IF NOT EXISTS community.tb_ban_vote_ballot (
    fk_id_vote VARCHAR(12) NOT NULL REFERENCES community.tb_ban_vote(id_vote) ON DELETE CASCADE,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_vote, fk_id_user)    -- Um voto por pessoa, no tópico ou no privado
);

-- Avisos enviados no privado, para atualizar no fim e saber quem não recebeu.
CREATE TABLE IF NOT EXISTS community.tb_ban_vote_notice (
    fk_id_vote VARCHAR(12) NOT NULL REFERENCES community.tb_ban_vote(id_vote) ON DELETE CASCADE,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    message_id BIGINT,                      -- NULL = não entregue
    error VARCHAR(300),
    PRIMARY KEY (fk_id_vote, fk_id_user)
);
