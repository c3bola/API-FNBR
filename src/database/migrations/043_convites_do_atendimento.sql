-- Convites do grupo de atendimento -----------------------------------------------------------------------------
-- O Telegram não lista os links que um bot criou. Guardar todos é o que permite revogar também os antigos.
CREATE TABLE IF NOT EXISTS community.tb_ticket_invite (
    id_invite BIGSERIAL PRIMARY KEY,
    fk_id_ticket VARCHAR(8) NOT NULL REFERENCES community.tb_ticket(id_ticket) ON DELETE CASCADE,
    chat_id BIGINT NOT NULL,
    link TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    revoked_at TIMESTAMPTZ,
    UNIQUE (fk_id_ticket, link)
);
COMMENT ON TABLE community.tb_ticket_invite IS 'Links criados para entrar no grupo da equipe. revoked_at só é preenchido quando o Telegram confirma.';
CREATE INDEX IF NOT EXISTS idx_ticket_invite_active ON community.tb_ticket_invite (id_invite) WHERE revoked_at IS NULL;

-- Do que já existe só se conhece o último link de cada atendimento.
INSERT INTO community.tb_ticket_invite (fk_id_ticket, chat_id, link, created_at)
SELECT id_ticket, service_chat_id, invite_link, created_at FROM community.tb_ticket WHERE invite_link LIKE 'https://t.me/%' AND service_chat_id IS NOT NULL
ON CONFLICT (fk_id_ticket, link) DO NOTHING;
