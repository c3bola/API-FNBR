-- Chamado aos administradores (#adm, #admin, /adm e /admin) com botões e conferência pelo Clubinho.
-- Aditiva e repetível; a versão anterior da API ignora a coluna nova e continua criando só pedidos.

-- 'request': um assinante pediu a votação. 'report': alguém chamou a equipe e o Clubinho foi convidado a conferir.
ALTER TABLE community.tb_ban_vote ADD COLUMN IF NOT EXISTS kind VARCHAR(10) NOT NULL DEFAULT 'request';
ALTER TABLE community.tb_ban_vote DROP CONSTRAINT IF EXISTS chk_ban_vote_kind;
ALTER TABLE community.tb_ban_vote ADD CONSTRAINT chk_ban_vote_kind CHECK (kind IN ('request', 'report'));

INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, min_access_level, requires_worker)
SELECT m.id_module, '/adm', ARRAY['/admin'], 'Chama os administradores', 'community', 'community', FALSE
FROM bot_engine.tb_bot b JOIN bot_engine.tb_module m ON m.fk_id_bot = b.id_bot AND m.code = 'moderacao'
WHERE b.category = 'Moderação'
ON CONFLICT (fk_id_module, command_trigger) DO NOTHING;
