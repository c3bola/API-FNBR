-- Jogos: do que o placar é feito, a atualização dos jogos abertos e o que a pessoa resgatou sem pagar.
ALTER TABLE gamification.tb_game ADD COLUMN IF NOT EXISTS release INT NOT NULL DEFAULT 1;
ALTER TABLE gamification.tb_game ADD COLUMN IF NOT EXISTS released_at TIMESTAMPTZ;

ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS haul INT NOT NULL DEFAULT 0;
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS style INT NOT NULL DEFAULT 0;
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS combo INT NOT NULL DEFAULT 1;
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS letters INT NOT NULL DEFAULT 0;
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS words INT NOT NULL DEFAULT 0;

-- Preço zero é o que era grátis, ou já estava liberado, quando a pessoa usou.
ALTER TABLE gamification.tb_game_character DROP CONSTRAINT IF EXISTS tb_game_character_price_check;
ALTER TABLE gamification.tb_game_character ADD CONSTRAINT tb_game_character_price_check CHECK (price >= 0);
ALTER TABLE gamification.tb_game_track DROP CONSTRAINT IF EXISTS tb_game_track_price_check;
ALTER TABLE gamification.tb_game_track ADD CONSTRAINT tb_game_track_price_check CHECK (price >= 0);
ALTER TABLE gamification.tb_game_glider DROP CONSTRAINT IF EXISTS tb_game_glider_price_check;
ALTER TABLE gamification.tb_game_glider ADD CONSTRAINT tb_game_glider_price_check CHECK (price >= 0);

-- Invasões: trechos de corridas aprovadas, que outras pessoas encontram depois de completar a palavra. Só a pista e o caminho: de quem é, diz a
-- partida. Sem chave para ela: apagada a partida, o trecho fica anônimo até a última corrida que o usou deixar de ser conferível.
CREATE TABLE IF NOT EXISTS gamification.tb_game_ghost (
  id_run UUID PRIMARY KEY,
  fk_game VARCHAR(30) NOT NULL REFERENCES gamification.tb_game (code) ON DELETE CASCADE,
  track CHAR(64) NOT NULL,
  seed BIGINT NOT NULL,
  path INT[] NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_game_ghost_track ON gamification.tb_game_ghost (track, created_at DESC);
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS character_key VARCHAR(30);
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS rivals UUID[] NOT NULL DEFAULT '{}';
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS invaded INT[] NOT NULL DEFAULT '{}';
CREATE TABLE IF NOT EXISTS gamification.tb_game_invasion (
  fk_id_run UUID NOT NULL REFERENCES gamification.tb_game_run (id_run) ON DELETE CASCADE,
  fk_id_rival UUID NOT NULL REFERENCES iam.tb_user (id_user) ON DELETE CASCADE,
  has_passed BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (fk_id_run, fk_id_rival)
);
CREATE INDEX IF NOT EXISTS ix_game_invasion_rival ON gamification.tb_game_invasion (fk_id_rival, created_at DESC);
