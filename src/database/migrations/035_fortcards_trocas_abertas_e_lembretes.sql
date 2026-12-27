-- FortCards: pedidos de troca em que a outra pessoa escolhe o card, cards marcados para troca e contagem por tipo.
-- Sorteio: quem não quer mais a dica do cadastro automático.
-- Aditiva e repetível; a versão anterior da API ignora as colunas novas e segue gravando sem elas.

ALTER TABLE gamification.tb_fortcards_album ADD COLUMN IF NOT EXISTS is_for_trade BOOLEAN NOT NULL DEFAULT FALSE;
COMMENT ON COLUMN gamification.tb_fortcards_album.is_for_trade IS 'A pessoa aceita entregar este card a quem atender um pedido dela.';
CREATE INDEX IF NOT EXISTS idx_fortcards_album_for_trade ON gamification.tb_fortcards_album (fk_id_user) WHERE is_for_trade;

ALTER TABLE gamification.tb_fortcards_trade ADD COLUMN IF NOT EXISTS is_wanted BOOLEAN NOT NULL DEFAULT FALSE;
COMMENT ON COLUMN gamification.tb_fortcards_trade.is_wanted IS 'Quem abriu só disse o que quer: o card que ele entrega é escolhido por quem aceita, entre os marcados para troca.';

INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, min_access_level, requires_worker)
SELECT m.id_module, '/paratroca', ARRAY['/paratrocar']::text[], 'Marca os cards que a pessoa aceita entregar em uma troca', 'community', 'community', FALSE
FROM bot_engine.tb_bot b JOIN bot_engine.tb_module m ON m.fk_id_bot = b.id_bot AND m.code = 'trocas'
WHERE b.category = 'Coleção de Cards'
ON CONFLICT (fk_id_module, command_trigger) DO NOTHING;

-- Uma linha por aviso que a pessoa desligou. Vale para o bot original e as cópias.
CREATE TABLE IF NOT EXISTS bot_engine.tb_muted_reminder (
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    reminder VARCHAR(30) NOT NULL CHECK (reminder IN ('mp_register')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_user, reminder)
);
