-- Conversa do atendimento no grupo da equipe, códigos de apoiador por grupo e /comprovante no bot de sorteio.
-- Aditiva e repetível; compatível com a versão anterior da API e do gateway.

-- ------------------------------------------------------------------------------
-- Atendimento: o que a pessoa conversou no grupo da equipe
-- ------------------------------------------------------------------------------
-- A boas-vindas do bot no grupo marca o início (o ID dela é o "offset"); a saída, ou o fim do ticket, marca o fim.
ALTER TABLE community.tb_ticket ADD COLUMN IF NOT EXISTS joined_chat_id BIGINT;
ALTER TABLE community.tb_ticket ADD COLUMN IF NOT EXISTS joined_message_id BIGINT;
ALTER TABLE community.tb_ticket ADD COLUMN IF NOT EXISTS joined_at TIMESTAMPTZ;
ALTER TABLE community.tb_ticket ADD COLUMN IF NOT EXISTS left_at TIMESTAMPTZ;

-- Só é gravado o que chega ao grupo da equipe enquanto alguém com ticket está lá dentro.
CREATE TABLE IF NOT EXISTS community.tb_support_chat_message (
    chat_id      BIGINT      NOT NULL,
    message_id   BIGINT      NOT NULL,
    thread_id    BIGINT,
    fk_id_author UUID        REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    text         TEXT,
    media_type   VARCHAR(20),
    sent_at      TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (chat_id, message_id)
);
COMMENT ON TABLE community.tb_support_chat_message IS 'Messages posted in the staff support group while a ticket holder is inside. Shown per ticket by message id range.';
CREATE INDEX IF NOT EXISTS idx_support_chat_message_sent ON community.tb_support_chat_message (chat_id, sent_at);

-- ------------------------------------------------------------------------------
-- Códigos de apoiador: em quais grupos aparecem nas imagens dos bots
-- ------------------------------------------------------------------------------
-- Vazio: em todos os grupos, no privado e no site.
ALTER TABLE economy.tb_supporter_code ADD COLUMN IF NOT EXISTS community_ids UUID[] NOT NULL DEFAULT '{}';

-- ------------------------------------------------------------------------------
-- /comprovante no bot de sorteio (e nas cópias): liberação manual por um administrador
-- ------------------------------------------------------------------------------
INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, min_access_level)
SELECT m.id_module, '/comprovante', ARRAY['/recibo'],
       'Envia o comprovante do PIX para um administrador liberar a assinatura', 'community', 'community'
FROM bot_engine.tb_bot b
JOIN bot_engine.tb_module m ON m.fk_id_bot = b.id_bot AND m.code = 'clubinho'
WHERE COALESCE(b.fk_id_source_bot, b.id_bot) = 'sorteio'
ON CONFLICT (fk_id_module, command_trigger) DO NOTHING;

-- ------------------------------------------------------------------------------
-- Página própria no painel para os códigos de apoiador
-- ------------------------------------------------------------------------------
INSERT INTO iam.tb_permission (code, label, section, route, icon, sort_order, category, description) VALUES
('supporters.manage', 'Códigos de apoiador', 'COMUNIDADE', '/apoiadores', 'Heart', 76, 'community_mgmt',
 'Cadastro dos códigos de apoiador e de onde cada um aparece: site, grupos e imagens dos bots')
ON CONFLICT (code) DO NOTHING;
INSERT INTO iam.tb_role_permission (fk_id_role, fk_id_permission)
SELECT r.id_role, p.id_permission FROM iam.tb_role r CROSS JOIN iam.tb_permission p WHERE r.is_admin AND p.code = 'supporters.manage'
ON CONFLICT DO NOTHING;
