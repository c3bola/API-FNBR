-- Avaliações dos combos publicados no Elementário e combos montados no próprio site.
-- Aditiva e repetível; compatível com a versão anterior da API.

-- Uma nota de 1 a 5 por pessoa e combo. Quem avalia pode mudar a nota ou retirá-la.
CREATE TABLE IF NOT EXISTS cosmetics.tb_combo_rating (
    fk_id_combo UUID        NOT NULL REFERENCES cosmetics.tb_combo(id_combo) ON DELETE CASCADE,
    fk_id_user  UUID        NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    stars       SMALLINT    NOT NULL CHECK (stars BETWEEN 1 AND 5),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_combo, fk_id_user)
);
COMMENT ON TABLE cosmetics.tb_combo_rating IS 'Star ratings (1-5) given on the Elementario site to published combos. One per person and combo.';
CREATE INDEX IF NOT EXISTS idx_combo_rating_user ON cosmetics.tb_combo_rating (fk_id_user);

-- Combos montados no site não têm bot nem grupo: a origem fica registrada para o histórico da equipe.
ALTER TABLE cosmetics.tb_combo ADD COLUMN IF NOT EXISTS source VARCHAR(10) NOT NULL DEFAULT 'bot';
ALTER TABLE cosmetics.tb_combo DROP CONSTRAINT IF EXISTS chk_combo_source;
ALTER TABLE cosmetics.tb_combo ADD CONSTRAINT chk_combo_source CHECK (source IN ('bot', 'site'));
