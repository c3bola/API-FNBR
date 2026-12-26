-- FortCards: liberação automática das skins já lançadas, origem a conferir e agendamento.
-- Aditiva e repetível; a versão anterior da API ignora as colunas novas. Quem libera os cards é a API, ao iniciar (`fortcards.catalog.ts`).

ALTER TABLE gamification.tb_fortcards_card ADD COLUMN IF NOT EXISTS is_auto BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE gamification.tb_fortcards_card ADD COLUMN IF NOT EXISTS needs_review BOOLEAN NOT NULL DEFAULT FALSE;
COMMENT ON COLUMN gamification.tb_fortcards_card.is_auto IS 'A origem e a situação ainda são decididas pelo sistema. Falso depois que alguém mexe no card.';
COMMENT ON COLUMN gamification.tb_fortcards_card.needs_review IS 'Origem presumida como Loja de Itens, mas a skin chegou no dia em que a temporada começou, como as do Passe.';
-- A sincronização não muda `updated_at`: só as pessoas mudam.
UPDATE gamification.tb_fortcards_card SET is_auto = FALSE WHERE is_auto AND updated_at > created_at;

CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_schedule (
    id_schedule SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    card_ids INT[] NOT NULL CHECK (CARDINALITY(card_ids) > 0),
    starts_at TIMESTAMPTZ,                  -- Quando os cards passam a sair nos pacotinhos; nulo se só há fim
    ends_at TIMESTAMPTZ,                    -- Quando deixam de sair; nulo para ficarem
    started_at TIMESTAMPTZ,
    ended_at TIMESTAMPTZ,
    fk_id_created_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (starts_at IS NOT NULL OR ends_at IS NOT NULL),
    CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS idx_fortcards_schedule_open ON gamification.tb_fortcards_schedule (id_schedule)
    WHERE (starts_at IS NOT NULL AND started_at IS NULL) OR (ends_at IS NOT NULL AND ended_at IS NULL);
