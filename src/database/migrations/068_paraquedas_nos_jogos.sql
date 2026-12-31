-- Paraquedas da chegada comprados com pontos, como as músicas.
CREATE TABLE IF NOT EXISTS gamification.tb_game_glider (
    fk_game VARCHAR(30) NOT NULL REFERENCES gamification.tb_game(code) ON DELETE CASCADE,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    glider_key VARCHAR(30) NOT NULL,
    price INT NOT NULL CHECK (price > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_game, fk_id_user, glider_key)
);
