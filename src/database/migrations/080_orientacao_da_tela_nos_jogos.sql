-- Jogos: como a tela estava em cada corrida, em pé, deitada ou virada no meio. Aditiva e repetível.
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS orientation VARCHAR(10) CHECK (orientation IN ('portrait', 'landscape', 'mixed'));
COMMENT ON COLUMN gamification.tb_game_run.orientation IS 'Dita pelo navegador. Nula nas corridas anteriores a esta coluna.';
