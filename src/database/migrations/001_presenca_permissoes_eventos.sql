-- Presença por bot e grupo, piso de papel dos comandos, políticas por grupo, eventos dos bots e nome das pessoas.
-- Aditiva e repetível. Instalações novas também passam por aqui: schema.cjs aplica as migrações depois dos arquivos base.

-- ---- Nome das pessoas: "Usuário" só quando não há mais nada a mostrar ----
CREATE OR REPLACE VIEW iam.vw_user_profile AS
SELECT u.id_user, u.status, u.created_at,
       r.name AS role_name, r.is_admin, r.is_owner,
       i.provider_user_id::bigint AS telegram_id,
       COALESCE(NULLIF(BTRIM(i.provider_data->>'first_name'), ''), NULLIF(BTRIM(i.provider_data->>'last_name'), ''),
                NULLIF(i.provider_data->>'username', ''), NULLIF(NULLIF(BTRIM(u.metadata->>'real_name'), ''), 'Usuário'),
                NULLIF(BTRIM(g.provider_data->>'first_name'), ''), 'Usuário #' || RIGHT(i.provider_user_id, 4), 'Usuário') AS name,
       i.provider_data->>'username' AS username,
       COALESCE(NULLIF(i.provider_data->>'photo_url', ''), g.provider_data->>'photo_url') AS avatar_url
FROM iam.tb_user u
JOIN iam.tb_role r ON r.id_role = u.fk_id_role
LEFT JOIN iam.tb_user_identity i ON i.fk_id_user = u.id_user AND i.provider = 'telegram'
LEFT JOIN iam.tb_user_identity g ON g.fk_id_user = u.id_user AND g.provider = 'google';

-- ---- Vínculo confirmado no Telegram, e não só herdado da importação ----
ALTER TABLE community.tb_comunidade_member
    ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ,          -- Última resposta do Telegram sobre a pessoa neste grupo
    ADD COLUMN IF NOT EXISTS verify_attempt_at TIMESTAMPTZ;    -- Última tentativa, mesmo sem resposta

-- ---- Punições: gravar não significa que o Telegram aplicou ----
ALTER TABLE community.tb_moderation_action ADD COLUMN IF NOT EXISTS execution_error TEXT;
ALTER TABLE community.tb_moderation_action DROP CONSTRAINT IF EXISTS tb_moderation_action_status_check;
ALTER TABLE community.tb_moderation_action ADD CONSTRAINT tb_moderation_action_status_check
    CHECK (status IN ('active', 'revoked', 'expired', 'failed'));

-- ---- Presença de cada bot em cada grupo ----
ALTER TABLE bot_engine.tb_comunidade_bot_setting
    ADD COLUMN IF NOT EXISTS presence VARCHAR(10) NOT NULL DEFAULT 'unknown',
    ADD COLUMN IF NOT EXISTS presence_event_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS presence_checked_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS presence_error TEXT,
    ADD COLUMN IF NOT EXISTS bot_status VARCHAR(20),
    ADD COLUMN IF NOT EXISTS bot_rights JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS policy_revision INT NOT NULL DEFAULT 0;
ALTER TABLE bot_engine.tb_comunidade_bot_setting DROP CONSTRAINT IF EXISTS chk_bot_presence;
ALTER TABLE bot_engine.tb_comunidade_bot_setting ADD CONSTRAINT chk_bot_presence CHECK (presence IN ('present', 'absent', 'unknown'));

-- "kicked" era um estado do grupo inteiro gravado por um único bot. Agora a saída pertence ao par bot e grupo.
UPDATE community.tb_comunidade SET status = 'active', updated_at = NOW() WHERE status = 'kicked';

-- ---- Papel mínimo de cada operação nativa ----
ALTER TABLE bot_engine.tb_command
    ADD COLUMN IF NOT EXISTS min_access_level VARCHAR(30) NOT NULL DEFAULT 'community',
    ADD COLUMN IF NOT EXISTS group_scope VARCHAR(10) NOT NULL DEFAULT 'all';
ALTER TABLE bot_engine.tb_command DROP CONSTRAINT IF EXISTS chk_command_min_access;
ALTER TABLE bot_engine.tb_command ADD CONSTRAINT chk_command_min_access CHECK (min_access_level IN ('community', 'club', 'admin'));
ALTER TABLE bot_engine.tb_command DROP CONSTRAINT IF EXISTS chk_command_group_scope;
ALTER TABLE bot_engine.tb_command ADD CONSTRAINT chk_command_group_scope CHECK (group_scope IN ('all', 'listed'));

UPDATE bot_engine.tb_command c SET min_access_level = 'admin'
FROM bot_engine.tb_module m
WHERE m.id_module = c.fk_id_module AND NOT c.is_custom AND c.min_access_level <> 'admin' AND m.fk_id_bot IN ('guardaoi', 'ioguard')
  AND c.command_trigger IN ('/ban', '/unban', '/mute', '/unmute', '/warn', '/open', '/close', '/fecharticket', '/link', '/listtopics');
UPDATE bot_engine.tb_command SET access_level = 'admin', updated_at = NOW() WHERE min_access_level = 'admin' AND access_level <> 'admin';

-- Lista preenchida continua negando por padrão mesmo que todos os grupos dela sejam excluídos.
UPDATE bot_engine.tb_command c SET group_scope = 'listed'
WHERE group_scope = 'all' AND EXISTS (SELECT 1 FROM bot_engine.tb_command_authorized_group g WHERE g.fk_id_command = c.id_command);

-- ---- Políticas por bot e grupo. Sem linha, vale a regra herdada ----
CREATE TABLE IF NOT EXISTS bot_engine.tb_group_policy (
    id_policy SERIAL PRIMARY KEY,
    fk_id_bot VARCHAR(50) NOT NULL REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    fk_id_comunidade UUID NOT NULL REFERENCES community.tb_comunidade(id_comunidade) ON DELETE CASCADE,
    fk_id_module INT REFERENCES bot_engine.tb_module(id_module) ON DELETE CASCADE,
    fk_id_command INT REFERENCES bot_engine.tb_command(id_command) ON DELETE CASCADE,
    is_allowed BOOLEAN NOT NULL,
    block_message TEXT,                     -- NULL = silêncio
    fk_id_updated_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_group_policy_target CHECK ((fk_id_module IS NULL) <> (fk_id_command IS NULL)),
    CONSTRAINT uk_group_policy UNIQUE NULLS NOT DISTINCT (fk_id_bot, fk_id_comunidade, fk_id_module, fk_id_command)
);

-- ---- Eventos dos bots e entrega no Telegram ----
CREATE TABLE IF NOT EXISTS bot_engine.tb_bot_event (
    id_event BIGSERIAL PRIMARY KEY,
    fk_id_bot VARCHAR(50) NOT NULL REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    kind VARCHAR(50) NOT NULL,              -- Mesmo nome do tópico: 'ban', 'erro', 'divulgacao'
    outcome VARCHAR(20) NOT NULL DEFAULT 'info' CHECK (outcome IN ('info', 'requested', 'applied', 'failed', 'reverted', 'pending')),
    summary VARCHAR(500) NOT NULL,          -- Sem formatação, token, pagamento ou conversa privada
    chat_id BIGINT,                         -- Grupo de origem
    actor_telegram_id BIGINT,
    target_telegram_id BIGINT,
    reference VARCHAR(100),                 -- Ação, sorteio ou solicitação relacionada
    delivery VARCHAR(20) NOT NULL CHECK (delivery IN ('delivered', 'no_channel', 'failed', 'skipped')),
    destination_chat_id BIGINT,
    destination_thread_id BIGINT,
    destination_message_id BIGINT,
    delivery_error VARCHAR(300),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_bot_event_recent ON bot_engine.tb_bot_event (fk_id_bot, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bot_event_retention ON bot_engine.tb_bot_event (created_at);
