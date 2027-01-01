-- Jogos: até onde cada corrida chegou no caminho do segredo. Nulo = ainda não medida. Aditiva e repetível.
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS secret_gates SMALLINT;
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS secret_height SMALLINT;
COMMENT ON COLUMN gamification.tb_game_run.secret_gates IS 'A maior sequência de portais atravessados no ar e deslizando.';
COMMENT ON COLUMN gamification.tb_game_run.secret_height IS 'Metros de altura na subida do segredo. Nulo para quem não entrou nela.';
CREATE INDEX IF NOT EXISTS ix_game_run_secret ON gamification.tb_game_run (fk_game, finished_at DESC) WHERE secret_gates > 0;
