-- FortCards: histórico do que as pessoas mudam nos cards, para desfazer uma ação em lote feita por engano.
-- Aditiva e repetível; a versão anterior da API não conhece a tabela.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_change (
    id_change SERIAL PRIMARY KEY,
    action VARCHAR(10) NOT NULL CHECK (action IN ('status', 'source', 'rarity', 'group', 'audience', 'only', 'card', 'undo', 'recover')),
    summary VARCHAR(300) NOT NULL,
    cards JSONB NOT NULL,                   -- [{ id, before, after }], só com os campos que mudaram
    cards_count INT NOT NULL CHECK (cards_count > 0),
    settings JSONB,                         -- Ajuste da coleção mudado junto: { before, after }
    fk_id_author UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    undone_at TIMESTAMPTZ,
    fk_id_undone_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL
);
COMMENT ON TABLE gamification.tb_fortcards_change IS 'Changes made to the cards by people, with the previous values, so they can be undone.';
CREATE INDEX IF NOT EXISTS idx_fortcards_change_created ON gamification.tb_fortcards_change (created_at DESC);
