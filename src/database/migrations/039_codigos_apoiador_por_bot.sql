-- Códigos de apoiador por bot: cada bot liga ou desliga, escolhe os códigos e escreve a própria mensagem.
-- Sem linha, o bot está desligado: um bot novo já aparece no painel sem precisar de migração.
-- Aditiva e repetível; a versão anterior da API ignora a tabela.
CREATE TABLE IF NOT EXISTS economy.tb_supporter_bot (
    fk_id_bot VARCHAR(50) PRIMARY KEY REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    is_active BOOLEAN NOT NULL DEFAULT FALSE,
    -- Mesmas regras de tb_supporter_placement
    mode VARCHAR(10) NOT NULL DEFAULT 'all' CHECK (mode IN ('all', 'fixed', 'random', 'group')),
    code_ids INT[] NOT NULL DEFAULT '{}',
    message TEXT,                                           -- HTML do Telegram; nula usa a padrão
    commands TEXT[] NOT NULL DEFAULT '{}',                  -- Comandos em que a mensagem entra sozinha no fim da resposta
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    fk_id_updated_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL
);
COMMENT ON TABLE economy.tb_supporter_bot IS 'Supporter code message of each bot, used by the {{support}} variable. No row means turned off.';

INSERT INTO economy.tb_supporter_bot (fk_id_bot, commands)
SELECT id_bot, '{/loja}' FROM bot_engine.tb_bot WHERE id_bot = 'lojarl'
ON CONFLICT (fk_id_bot) DO NOTHING;

INSERT INTO bot_engine.tb_dynamic_variable (tag, name, description, example_preview, scope, resolver_action) VALUES
('support', 'Código de apoiador', 'Mensagem de Códigos de apoiador deste bot (vazia se estiver desligada)', 'Use o código C3BOLA', 'command', 'supporter_code')
ON CONFLICT (tag) DO NOTHING;
