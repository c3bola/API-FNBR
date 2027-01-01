-- Jogos: o placar de uma conversa recomeça quando a equipe zera. Nenhuma partida é apagada: só contam as que terminaram depois. Aditiva e repetível.
CREATE TABLE IF NOT EXISTS gamification.tb_game_chat_reset (
    fk_game VARCHAR(30) NOT NULL REFERENCES gamification.tb_game(code) ON DELETE CASCADE,
    fk_id_bot VARCHAR(50) NOT NULL REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    chat_instance VARCHAR(64) NOT NULL,
    reset_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    fk_id_author UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    PRIMARY KEY (fk_game, fk_id_bot, chat_instance)
);
