-- FortCards: skins do Clube do Fortnite só para assinantes do Clubinho, com comando próprio, e consultas do site fortcards.me.
-- Aditiva e repetível; a versão anterior da API não lê nada daqui.

CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_crew_claim (
    id_claim BIGSERIAL PRIMARY KEY,
    fk_id_user UUID NOT NULL REFERENCES gamification.tb_fortcards_player(fk_id_user) ON DELETE CASCADE,
    fk_id_card INT NOT NULL REFERENCES gamification.tb_fortcards_card(id_card) ON DELETE RESTRICT,
    -- Mês de Brasília, no formato 2026-01. A cota vale por mês e não acumula.
    month CHAR(7) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
COMMENT ON TABLE gamification.tb_fortcards_crew_claim IS 'Cards do Clube do Fortnite recebidos pelo /clube.';
CREATE INDEX IF NOT EXISTS idx_fortcards_crew_claim_user ON gamification.tb_fortcards_crew_claim (fk_id_user, month);

-- A vitrine do site lista as ofertas abertas, das mais novas para as mais antigas.
CREATE INDEX IF NOT EXISTS idx_fortcards_trade_offers ON gamification.tb_fortcards_trade (created_at DESC) WHERE kind = 'offer' AND status = 'open';

INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, min_access_level, requires_worker)
SELECT m.id_module, '/clube', ARRAY[]::text[], 'Entrega uma skin do Clube do Fortnite, só para assinantes do Clubinho', 'club', 'club', TRUE
FROM bot_engine.tb_bot b JOIN bot_engine.tb_module m ON m.fk_id_bot = b.id_bot AND m.code = 'colecao'
WHERE b.category = 'Coleção de Cards'
ON CONFLICT (fk_id_module, command_trigger) DO NOTHING;
