-- Grupos e canais em que nenhum bot pode ficar. Guarda o ID do Telegram, e não a comunidade: dá para bloquear um que nunca foi cadastrado.
-- Aditiva e repetível; a versão anterior da API não lê esta tabela.
CREATE TABLE IF NOT EXISTS community.tb_blocked_chat (
    chat_id VARCHAR(100) PRIMARY KEY,       -- Chat ID do Telegram
    name VARCHAR(255),
    type VARCHAR(50),
    reason VARCHAR(300),
    previous_status VARCHAR(20),            -- Situação da comunidade antes do bloqueio, devolvida ao desbloquear
    fk_id_created_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
