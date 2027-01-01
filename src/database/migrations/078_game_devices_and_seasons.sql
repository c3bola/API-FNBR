-- Jogos: o aparelho de cada corrida, o placar próprio do site e a nova temporada do jogo inteiro. Aditiva e repetível.
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS device VARCHAR(10) CHECK (device IN ('mobile', 'desktop'));
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS is_ranked BOOLEAN NOT NULL DEFAULT TRUE;
COMMENT ON COLUMN gamification.tb_game_run.device IS 'Nulo nas corridas anteriores a esta coluna.';
COMMENT ON COLUMN gamification.tb_game_run.is_ranked IS 'Falso: a corrida vale pontos e missões, mas fica fora do placar da conversa, por ter sido no computador. É decidido no fim dela.';

-- O site tem um placar como o de um grupo, com "site" no lugar do bot e da conversa: não há um bot para a chave estrangeira apontar.
ALTER TABLE gamification.tb_game_chat_reset DROP CONSTRAINT IF EXISTS tb_game_chat_reset_fk_id_bot_fkey;
ALTER TABLE gamification.tb_game_chat_season DROP CONSTRAINT IF EXISTS tb_game_chat_season_fk_id_bot_fkey;
ALTER TABLE gamification.tb_game_chat_schedule DROP CONSTRAINT IF EXISTS tb_game_chat_schedule_fk_id_bot_fkey;

CREATE TABLE IF NOT EXISTS gamification.tb_game_season (
    id_season UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    fk_game VARCHAR(30) NOT NULL REFERENCES gamification.tb_game(code) ON DELETE CASCADE,
    clears_points BOOLEAN NOT NULL,
    boards INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    fk_id_author UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    restored_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS ix_game_season_game ON gamification.tb_game_season (fk_game, created_at DESC);
-- Os pontos da loja que a temporada tirou de cada pessoa, para poderem voltar.
CREATE TABLE IF NOT EXISTS gamification.tb_game_season_points (
    fk_id_season UUID NOT NULL REFERENCES gamification.tb_game_season(id_season) ON DELETE CASCADE,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    points INT NOT NULL CHECK (points > 0),
    PRIMARY KEY (fk_id_season, fk_id_user)
);
CREATE INDEX IF NOT EXISTS ix_game_season_points_user ON gamification.tb_game_season_points (fk_id_user);
ALTER TABLE gamification.tb_game_chat_season ADD COLUMN IF NOT EXISTS fk_id_season UUID REFERENCES gamification.tb_game_season(id_season) ON DELETE SET NULL;
COMMENT ON COLUMN gamification.tb_game_chat_season.fk_id_season IS 'A temporada do jogo inteiro que fechou este placar. Nulo: ele foi zerado sozinho.';
