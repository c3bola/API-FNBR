-- Comandos: "só no privado" deixa de ser regra do código e vira opção do painel, desligada por padrão.
-- Aditiva e repetível; a versão anterior da API ignora a coluna.

DO $$
BEGIN
  -- Só na criação da coluna: repetir a migração não desfaz o que foi escolhido no painel.
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'bot_engine' AND table_name = 'tb_command' AND column_name = 'is_private_only') THEN
    ALTER TABLE bot_engine.tb_command ADD COLUMN is_private_only BOOLEAN NOT NULL DEFAULT FALSE;
    -- Os que o código prendia ao privado passam a valer nos grupos, com a resposta visível só para quem pediu.
    UPDATE bot_engine.tb_command c SET is_ephemeral = TRUE
    FROM bot_engine.tb_module m JOIN bot_engine.tb_bot b ON b.id_bot = m.fk_id_bot
    WHERE m.id_module = c.fk_id_module AND NOT c.is_custom AND (
      (b.category = 'Engajamento' AND c.command_trigger = '/sendrank')
      OR (b.category = 'Coleção de Cards' AND c.command_trigger IN ('/card', '/estrela', '/clube', '/capa', '/tarefas', '/evoluir'))
      OR (b.category = 'Moderação' AND c.command_trigger IN ('/tag', '/livre', '/atendimento'))
      OR (b.category = 'Sorteios' AND c.command_trigger IN ('/regulamento', '/assinatura', '/pix', '/caixa', '/sub', '/settag', '/cadastro', '/comprovante')));
  END IF;
END $$;
COMMENT ON COLUMN bot_engine.tb_command.is_private_only IS 'Num grupo, o comando não roda: a pessoa é avisada para usá-lo no privado do bot.';
