-- FortCards: central de notificações, no site e no privado do bot.
-- Aditiva e repetível; a versão anterior da API não lê as tabelas nem as colunas novas.

CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_notice (
    id_notice BIGSERIAL PRIMARY KEY,
    kind VARCHAR(10) NOT NULL CHECK (kind IN ('trade', 'bonus', 'quest', 'story', 'manual')), -- 'manual' é escrita no painel; as outras saem sozinhas
    title VARCHAR(100) NOT NULL,
    body VARCHAR(1000) NOT NULL DEFAULT '',            -- Texto puro
    link VARCHAR(300),                                 -- Caminho no site ou endereço https
    audience VARCHAR(10) NOT NULL CHECK (audience IN ('all', 'club', 'user')),
    fk_id_user UUID REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    to_site BOOLEAN NOT NULL,
    to_bot BOOLEAN NOT NULL,
    send_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    started_at TIMESTAMPTZ,                            -- Quando os destinatários foram definidos. NULL: ainda não saiu
    fk_id_created_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_fortcards_notice_user CHECK ((audience = 'user') = (fk_id_user IS NOT NULL)),
    CONSTRAINT chk_fortcards_notice_place CHECK (to_site OR to_bot)
);
CREATE INDEX IF NOT EXISTS idx_fortcards_notice_due ON gamification.tb_fortcards_notice (send_at) WHERE started_at IS NULL;

-- Uma linha por pessoa que recebe: a leitura no site e o envio pelo bot.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_notice_target (
    fk_id_notice BIGINT NOT NULL REFERENCES gamification.tb_fortcards_notice(id_notice) ON DELETE CASCADE,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    read_at TIMESTAMPTZ,
    bot_status VARCHAR(10) CHECK (bot_status IN ('pending', 'sent', 'failed')), -- NULL: não vai pelo bot
    attempts INT NOT NULL DEFAULT 0,
    next_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    error_message VARCHAR(500),
    PRIMARY KEY (fk_id_notice, fk_id_user)
);
CREATE INDEX IF NOT EXISTS idx_fortcards_notice_target_user ON gamification.tb_fortcards_notice_target (fk_id_user, fk_id_notice DESC);
CREATE INDEX IF NOT EXISTS idx_fortcards_notice_target_pending ON gamification.tb_fortcards_notice_target (next_at) WHERE bot_status = 'pending';

-- Para onde vai cada aviso automático. Os dois desligados: não sai.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_notice_rule (
    kind VARCHAR(10) PRIMARY KEY CHECK (kind IN ('trade', 'bonus', 'quest', 'story')),
    to_site BOOLEAN NOT NULL DEFAULT TRUE,
    to_bot BOOLEAN NOT NULL DEFAULT TRUE
);
INSERT INTO gamification.tb_fortcards_notice_rule (kind) VALUES ('trade'), ('bonus'), ('quest'), ('story') ON CONFLICT DO NOTHING;

ALTER TABLE gamification.tb_fortcards_player ADD COLUMN IF NOT EXISTS bot_notices BOOLEAN NOT NULL DEFAULT TRUE;
COMMENT ON COLUMN gamification.tb_fortcards_player.bot_notices IS 'Se a pessoa também quer as notificações no privado do bot.';

-- Missões e álbuns que já estavam no ar não são novidade. Só na primeira vez: repetir a migração não cala o que ainda vai ser avisado.
DO $$
BEGIN
IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'gamification' AND table_name = 'tb_fortcards_quest' AND column_name = 'announced_at') THEN
    ALTER TABLE gamification.tb_fortcards_quest ADD COLUMN announced_at TIMESTAMPTZ;
    UPDATE gamification.tb_fortcards_quest SET announced_at = NOW() WHERE is_active;
END IF;
IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'gamification' AND table_name = 'tb_fortcards_story' AND column_name = 'announced_at') THEN
    ALTER TABLE gamification.tb_fortcards_story ADD COLUMN announced_at TIMESTAMPTZ;
    UPDATE gamification.tb_fortcards_story SET announced_at = NOW() WHERE is_published;
END IF;
END $$;

INSERT INTO iam.tb_permission (code, label, section, route, icon, sort_order, category, description) VALUES
('fortcards.notices', 'Notificações', 'FORTCARDS', '/fortcards/notificacoes', 'Megaphone', 75, 'community_mgmt', 'Avisos aos jogadores, no site e no privado do bot')
ON CONFLICT (code) DO NOTHING;

INSERT INTO iam.tb_role_permission (fk_id_role, fk_id_permission)
SELECT r.id_role, p.id_permission FROM iam.tb_role r CROSS JOIN iam.tb_permission p WHERE r.is_admin AND p.code = 'fortcards.notices'
ON CONFLICT DO NOTHING;
