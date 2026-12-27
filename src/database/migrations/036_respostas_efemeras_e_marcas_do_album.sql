-- Comandos: o painel escolhe se, num grupo, só quem pediu vê a resposta.
-- FortCards: cards favoritos e quantas cópias de cada card estão disponíveis para troca.
-- Aditiva e repetível; a versão anterior da API ignora as colunas novas e segue gravando sem elas.

DO $$
BEGIN
  -- Só na criação da coluna: repetir a migração não desfaz o que foi escolhido no painel.
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'bot_engine' AND table_name = 'tb_command' AND column_name = 'is_ephemeral') THEN
    ALTER TABLE bot_engine.tb_command ADD COLUMN is_ephemeral BOOLEAN NOT NULL DEFAULT TRUE;
    -- O que já era público continua público: os comandos criados no painel e os que são assunto do grupo.
    UPDATE bot_engine.tb_command c SET is_ephemeral = FALSE
    FROM bot_engine.tb_module m JOIN bot_engine.tb_bot b ON b.id_bot = m.fk_id_bot
    WHERE m.id_module = c.fk_id_module AND (c.is_custom
      OR (b.category = 'Engajamento' AND c.command_trigger IN ('/fortme', '/fortgirl', '/jonesyme', '/tryhardme', '/x1', '/x1stats', '/ranking', '/guardioes', '/diario', '/jardim'))
      OR (b.category = 'Coleção de Cards' AND c.command_trigger = '/trocar')
      OR (b.category = 'Moderação' AND c.command_trigger = '/adm'));
  END IF;
END $$;
COMMENT ON COLUMN bot_engine.tb_command.is_ephemeral IS 'Num grupo, só quem enviou o comando vê a resposta.';

ALTER TABLE gamification.tb_fortcards_album ADD COLUMN IF NOT EXISTS is_favorite BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE gamification.tb_fortcards_album ADD COLUMN IF NOT EXISTS trade_amount INT CHECK (trade_amount > 0);
COMMENT ON COLUMN gamification.tb_fortcards_album.is_favorite IS 'Marcado pela pessoa na própria coleção. Só ela vê.';
COMMENT ON COLUMN gamification.tb_fortcards_album.trade_amount IS 'Quantas cópias um card marcado para troca tem disponíveis. Nulo = todas.';
