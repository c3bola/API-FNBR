-- Jogos: quem joga no modo fácil, e quais corridas contam nas missões. Aditiva e repetível.
CREATE TABLE IF NOT EXISTS gamification.tb_game_easy_player (
    fk_game VARCHAR(30) NOT NULL REFERENCES gamification.tb_game(code) ON DELETE CASCADE,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_author UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_game, fk_id_user)
);
-- A corrida foi jogada com as regras do modo fácil.
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS is_easy BOOLEAN NOT NULL DEFAULT FALSE;
-- Falso no modo fácil sem recompensas e para quem está com pontos reduzidos, quando o painel não deixa contar.
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS counts_quests BOOLEAN NOT NULL DEFAULT TRUE;
COMMENT ON COLUMN gamification.tb_game_run.full_score IS 'O placar que a pessoa fez, quando score guarda menos: pontos reduzidos, ou modo fácil fora dos rankings (score = 0).';
