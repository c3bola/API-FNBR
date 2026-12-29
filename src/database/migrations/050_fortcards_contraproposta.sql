-- FortCards: quem vê uma oferta da vitrine pode propor outros cards a quem a publicou.
-- Aditiva e repetível; para a versão anterior da API, a proposta é uma troca direta comum.

ALTER TABLE gamification.tb_fortcards_trade ADD COLUMN IF NOT EXISTS fk_id_counter_of UUID REFERENCES gamification.tb_fortcards_trade(id_trade) ON DELETE SET NULL;
COMMENT ON COLUMN gamification.tb_fortcards_trade.fk_id_counter_of IS 'Oferta que esta troca quer negociar. Quando uma das duas é feita, a outra é cancelada.';
CREATE INDEX IF NOT EXISTS idx_fortcards_trade_counter ON gamification.tb_fortcards_trade (fk_id_counter_of) WHERE fk_id_counter_of IS NOT NULL;
