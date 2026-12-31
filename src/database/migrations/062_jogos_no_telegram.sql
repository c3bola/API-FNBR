-- Jogos dentro do Telegram: nome curto do jogo em cada bot, quem abriu o jogo e em qual conversa, e o envio do placar. Aditiva e repetível.

-- { "fortme": "infinito" }: o nome curto criado no BotFather. Bot sem nome aqui mostra só o link do site.
ALTER TABLE gamification.tb_game ADD COLUMN IF NOT EXISTS telegram JSONB NOT NULL DEFAULT '{}';

-- Cada toque em "Jogar" numa mensagem do Telegram.
CREATE TABLE IF NOT EXISTS gamification.tb_game_launch (
    id_launch UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    fk_game VARCHAR(30) NOT NULL REFERENCES gamification.tb_game(code) ON DELETE CASCADE,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_bot VARCHAR(50) NOT NULL REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    telegram_user_id BIGINT NOT NULL,
    chat_id BIGINT,                         -- Nulos numa mensagem enviada pelo modo inline, que traz `inline_message_id`
    message_id BIGINT,
    inline_message_id VARCHAR(200),
    chat_instance VARCHAR(64) NOT NULL,     -- A conversa, também quando o Telegram não diz qual é
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_game_launch_chat ON gamification.tb_game_launch (fk_id_bot, chat_instance);
CREATE INDEX IF NOT EXISTS idx_game_launch_user ON gamification.tb_game_launch (fk_id_user);

ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS fk_launch UUID REFERENCES gamification.tb_game_launch(id_launch) ON DELETE SET NULL;
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS score_next_at TIMESTAMPTZ;      -- Quando tentar enviar o placar; nulo: nada a enviar
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS score_attempts INT NOT NULL DEFAULT 0;
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS score_sent_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_game_run_launch ON gamification.tb_game_run (fk_launch) WHERE fk_launch IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_game_run_score ON gamification.tb_game_run (score_next_at) WHERE score_next_at IS NOT NULL;

-- Personagens comprados com pontos. Os que se liberam pelo total de pontos ganhos são calculados, nunca guardados.
CREATE TABLE IF NOT EXISTS gamification.tb_game_character (
    fk_game VARCHAR(30) NOT NULL REFERENCES gamification.tb_game(code) ON DELETE CASCADE,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    character_key VARCHAR(30) NOT NULL,
    price INT NOT NULL CHECK (price > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_game, fk_id_user, character_key)
);
