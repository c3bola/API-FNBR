-- Jogos: pontos reduzidos para quem a equipe suspeita de trapaça, e a leitura dos toques somando as partidas da pessoa. Aditiva e repetível.
ALTER TABLE gamification.tb_game_player ADD COLUMN IF NOT EXISTS is_reduced BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE gamification.tb_game_player ADD COLUMN IF NOT EXISTS reduced_at TIMESTAMPTZ;
COMMENT ON COLUMN gamification.tb_game_player.is_reduced IS 'A pessoa joga sem ser avisada, e o placar e os pontos das partidas que terminarem valem só uma parte (rewards.reducedRate do jogo).';

-- O placar que a pessoa fez, quando `score` guarda só a parte que conta. Nulo em quase todas.
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS full_score INT;
-- A quantos instantes do perigo foi cada pulo do chão; sai junto com os toques, depois de 30 dias.
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS leads REAL[];
-- Quanto os toques se repetem nesta partida e nas recentes da pessoa (`Reading` em games.review.ts).
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS reading JSONB;
