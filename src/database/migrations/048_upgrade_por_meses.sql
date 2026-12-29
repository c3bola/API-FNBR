-- Upgrade pelos meses que a pessoa escolher, com pedido e confirmação pelo Pix.
-- Aditiva e repetível: a versão anterior da API ignora a linha do tempo e segue só o plano atual.

-- Planos seguintes da assinatura: [{ "versionId": 3, "until": "2027-02-10" }, ...], do atual ao último. Vazia, há um plano só até o fim.
ALTER TABLE economy.tb_subscription ADD COLUMN IF NOT EXISTS plan_schedule JSONB NOT NULL DEFAULT '[]';
COMMENT ON COLUMN economy.tb_subscription.plan_schedule IS 'Timeline of plans, current first. The current one is always fk_id_plan_version; empty when a single plan runs to end_date.';

-- Pedido de upgrade: o preço fica travado até vencer e o Pix desse valor o confirma sozinho.
CREATE TABLE IF NOT EXISTS economy.tb_club_upgrade_order (
    id_order UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_plan INT NOT NULL REFERENCES economy.tb_club_plan(id_plan),
    months INT NOT NULL CHECK (months BETWEEN 1 AND 60),
    price NUMERIC(10, 2) NOT NULL CHECK (price > 0),
    status VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'cancelled')),
    fk_id_mp_payment UUID REFERENCES economy.tb_mp_pix_payment(id_mp_payment) ON DELETE SET NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Um pedido aberto por pessoa: o novo substitui o anterior.
CREATE UNIQUE INDEX IF NOT EXISTS uk_club_upgrade_order_pending ON economy.tb_club_upgrade_order (fk_id_user) WHERE status = 'pending';

-- FortCards: contas ligadas ------------------------------------------------------------------------------------
-- Toda conta do Google que já foi ligada a uma do Telegram. Só a primeira união soma as coleções: o que vem depois fica em 'held'
-- para a equipe decidir. O ID do Google é guardado só como hash, e continua aqui mesmo quando a pessoa apaga os dados do site.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_merge (
    id_merge BIGSERIAL PRIMARY KEY,
    google_hash CHAR(64) NOT NULL,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    status VARCHAR(10) NOT NULL CHECK (status IN ('linked', 'carried', 'held', 'delivered', 'discarded')),
    -- O que havia na conta que não foi somada: [{ "cardId": 12, "amount": 2 }]
    cards JSONB NOT NULL DEFAULT '[]',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_fortcards_merge_google ON gamification.tb_fortcards_merge (google_hash);
CREATE INDEX IF NOT EXISTS idx_fortcards_merge_user ON gamification.tb_fortcards_merge (fk_id_user);
INSERT INTO gamification.tb_fortcards_merge (google_hash, fk_id_user, status)
SELECT ENCODE(SHA256(g.provider_user_id::bytea), 'hex'), g.fk_id_user, 'linked' FROM iam.tb_user_identity g
JOIN iam.tb_user_identity t ON t.fk_id_user = g.fk_id_user AND t.provider = 'telegram'
WHERE g.provider = 'google' AND NOT EXISTS (SELECT 1 FROM gamification.tb_fortcards_merge m WHERE m.google_hash = ENCODE(SHA256(g.provider_user_id::bytea), 'hex'));

-- Descurtir guarda a data da primeira curtida: curtir de novo não conta como outra.
ALTER TABLE gamification.tb_fortcards_album_like ADD COLUMN IF NOT EXISTS removed_at TIMESTAMPTZ;

-- Cópias que saíram do álbum sem troca nem evolução: coleção apagada pela pessoa ou retirada pela equipe.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_removal (
    id_removal BIGSERIAL PRIMARY KEY,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_card INT NOT NULL REFERENCES gamification.tb_fortcards_card(id_card) ON DELETE CASCADE,
    amount INT NOT NULL CHECK (amount > 0),
    reason VARCHAR(10) NOT NULL CHECK (reason IN ('reset', 'staff')),
    fk_id_author UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_fortcards_removal_user ON gamification.tb_fortcards_removal (fk_id_user);

-- 'fix' acerta o extrato com o que já aconteceu, sem mudar o saldo.
ALTER TABLE gamification.tb_fortcards_statement DROP CONSTRAINT IF EXISTS tb_fortcards_statement_origin_check;
ALTER TABLE gamification.tb_fortcards_statement ADD CONSTRAINT tb_fortcards_statement_origin_check
    CHECK (origin IN ('start', 'free', 'card', 'daily', 'quest', 'bonus', 'shop', 'reset', 'left', 'back', 'fix'));

-- FortCards: inconsistências -----------------------------------------------------------------------------------
-- O que não bate na entrega de cards. O sistema só aponta; quem decide é a equipe.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_issue (
    id_issue BIGSERIAL PRIMARY KEY,
    kind VARCHAR(12) NOT NULL CHECK (kind IN ('merge', 'overspent', 'balance', 'extra', 'missing', 'trades')),
    -- O mesmo problema da mesma pessoa é sempre a mesma linha.
    fingerprint VARCHAR(120) NOT NULL UNIQUE,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_other UUID REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    coin VARCHAR(10),
    amount INT NOT NULL DEFAULT 0,
    cards JSONB NOT NULL DEFAULT '[]',
    status VARCHAR(10) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'applied', 'ignored', 'gone')),
    note VARCHAR(255),
    fk_id_author UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    decided_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    seen_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_fortcards_issue_status ON gamification.tb_fortcards_issue (status, id_issue DESC);

INSERT INTO iam.tb_permission (code, label, section, route, icon, sort_order, category, description) VALUES
('fortcards.issues', 'Inconsistências', 'FORTCARDS', '/fortcards/inconsistencias', 'ShieldAlert', 76, 'community_mgmt', 'O que não bate na entrega de cards e de moedas, para a equipe decidir')
ON CONFLICT (code) DO NOTHING;
INSERT INTO iam.tb_role_permission (fk_id_role, fk_id_permission)
SELECT r.id_role, p.id_permission FROM iam.tb_role r CROSS JOIN iam.tb_permission p WHERE r.is_admin AND p.code = 'fortcards.issues'
ON CONFLICT DO NOTHING;

-- Tópicos dos grupos ---------------------------------------------------------------------------------------------
-- O Telegram não lista os tópicos de um grupo: os bots guardam os que veem, e o painel os oferece como destino.
CREATE TABLE IF NOT EXISTS community.tb_telegram_topic (
    chat_id BIGINT NOT NULL,
    thread_id BIGINT NOT NULL CHECK (thread_id > 1),
    name VARCHAR(128) NOT NULL,
    is_closed BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (chat_id, thread_id)
);
INSERT INTO community.tb_telegram_topic (chat_id, thread_id, name, is_closed)
SELECT DISTINCT ON (c.platform_id, topic->>'id') c.platform_id::bigint, (topic->>'id')::bigint, LEFT(topic->>'name', 128), topic->>'status' = 'close'
FROM bot_engine.tb_comunidade_bot_setting s
JOIN community.tb_comunidade c ON c.id_comunidade = s.fk_id_comunidade AND c.platform = 'telegram' AND c.platform_id ~ '^-?[0-9]+$'
CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(s.config_data->'topics') = 'array' THEN s.config_data->'topics' ELSE '[]'::jsonb END) AS topic
WHERE topic->>'id' ~ '^[0-9]{1,15}$' AND (topic->>'id')::bigint > 1 AND COALESCE(topic->>'name', '') <> ''
ON CONFLICT DO NOTHING;
-- O tópico Geral não aceita ser citado no envio: sem número, a mensagem já vai para ele.
UPDATE bot_engine.tb_bot_channel SET thread_id = NULL WHERE thread_id <= 1;

-- Imagem ou emoji do plano, mostrado no perfil de quem assina nos sites.
ALTER TABLE economy.tb_club_plan ADD COLUMN IF NOT EXISTS badge_url VARCHAR(255);
ALTER TABLE economy.tb_club_plan ADD COLUMN IF NOT EXISTS badge_icon VARCHAR(16);
