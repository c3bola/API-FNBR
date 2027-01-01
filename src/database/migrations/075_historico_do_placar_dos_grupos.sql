-- Jogos: o placar zerado de um grupo fica 30 dias no histórico, pode voltar, e recomeça sozinho de tempos em tempos. Aditiva e repetível.
-- Nenhuma partida é copiada: cada placar é só o período em que as partidas da conversa contam.
CREATE TABLE IF NOT EXISTS gamification.tb_game_chat_season (
    id_season UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    fk_game VARCHAR(30) NOT NULL REFERENCES gamification.tb_game(code) ON DELETE CASCADE,
    fk_id_bot VARCHAR(50) NOT NULL REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    chat_instance VARCHAR(64) NOT NULL,
    counted TSTZMULTIRANGE NOT NULL,
    ended_at TIMESTAMPTZ NOT NULL,
    is_automatic BOOLEAN NOT NULL DEFAULT FALSE,
    fk_id_author UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS ix_game_chat_season_chat ON gamification.tb_game_chat_season (fk_game, fk_id_bot, chat_instance, ended_at DESC);

ALTER TABLE gamification.tb_game_chat_reset ADD COLUMN IF NOT EXISTS counted TSTZMULTIRANGE;
ALTER TABLE gamification.tb_game_chat_reset ADD COLUMN IF NOT EXISTS is_automatic BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE gamification.tb_game_chat_reset ADD COLUMN IF NOT EXISTS restored_at TIMESTAMPTZ;
COMMENT ON COLUMN gamification.tb_game_chat_reset.counted IS 'Quando as partidas contam no placar atual. Nulo: depois de reset_at.';

-- Sem bot e sem conversa, é o padrão do jogo. Com eles, a escolha do grupo; frequency nula diz que ele voltou a seguir o padrão.
CREATE TABLE IF NOT EXISTS gamification.tb_game_chat_schedule (
    fk_game VARCHAR(30) NOT NULL REFERENCES gamification.tb_game(code) ON DELETE CASCADE,
    fk_id_bot VARCHAR(50) REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    chat_instance VARCHAR(64),
    frequency VARCHAR(10) CHECK (frequency IN ('none', 'daily', 'weekly', 'biweekly', 'monthly')),
    hour SMALLINT NOT NULL DEFAULT 0 CHECK (hour BETWEEN 0 AND 23),
    day SMALLINT NOT NULL DEFAULT 1 CHECK (day BETWEEN 1 AND 28),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ((fk_id_bot IS NULL) = (chat_instance IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uk_game_chat_schedule ON gamification.tb_game_chat_schedule (fk_game, COALESCE(fk_id_bot, ''), COALESCE(chat_instance, ''));

-- O que foi zerado antes desta versão também entra no histórico.
INSERT INTO gamification.tb_game_chat_season (fk_game, fk_id_bot, chat_instance, counted, ended_at, fk_id_author)
SELECT z.fk_game, z.fk_id_bot, z.chat_instance, TSTZMULTIRANGE(TSTZRANGE(NULL, z.reset_at, '(]')), z.reset_at, z.fk_id_author FROM gamification.tb_game_chat_reset z
WHERE z.counted IS NULL AND z.reset_at > NOW() - INTERVAL '30 days'
  AND NOT EXISTS (SELECT 1 FROM gamification.tb_game_chat_season s WHERE s.fk_game = z.fk_game AND s.fk_id_bot = z.fk_id_bot AND s.chat_instance = z.chat_instance)
  AND EXISTS (SELECT 1 FROM gamification.tb_game_run r JOIN gamification.tb_game_launch l ON l.id_launch = r.fk_launch
    WHERE r.fk_game = z.fk_game AND l.fk_id_bot = z.fk_id_bot AND l.chat_instance = z.chat_instance AND r.status = 'approved' AND r.score > 0 AND r.finished_at <= z.reset_at);
