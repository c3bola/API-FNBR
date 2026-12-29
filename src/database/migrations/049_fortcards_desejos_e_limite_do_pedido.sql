-- FortCards: lista de desejos, com aviso, e quantos cards cada pedido em aberto aceita entregar.
-- Bot do Clubinho: "sorteio" sai das descrições que o público lê.
-- Aditiva e repetível; a versão anterior da API ignora o que é novo e segue entregando um card por pedido.

ALTER TABLE gamification.tb_fortcards_trade ADD COLUMN IF NOT EXISTS give_limit INT NOT NULL DEFAULT 1 CHECK (give_limit BETWEEN 1 AND 5);
COMMENT ON COLUMN gamification.tb_fortcards_trade.give_limit IS 'Num pedido em aberto, quantos cards marcados quem aceita pode escolher, no máximo.';

-- Cards que alguém está escolhendo pelo bot, até confirmar a troca.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_trade_pick (
    fk_id_trade UUID NOT NULL REFERENCES gamification.tb_fortcards_trade(id_trade) ON DELETE CASCADE,
    fk_id_user UUID NOT NULL REFERENCES gamification.tb_fortcards_player(fk_id_user) ON DELETE CASCADE,
    fk_id_card INT NOT NULL REFERENCES gamification.tb_fortcards_card(id_card) ON DELETE CASCADE,
    PRIMARY KEY (fk_id_trade, fk_id_user, fk_id_card)
);

CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_wish (
    fk_id_user UUID NOT NULL REFERENCES gamification.tb_fortcards_player(fk_id_user) ON DELETE CASCADE,
    fk_id_card INT NOT NULL REFERENCES gamification.tb_fortcards_card(id_card) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_user, fk_id_card)
);
CREATE INDEX IF NOT EXISTS idx_fortcards_wish_card ON gamification.tb_fortcards_wish (fk_id_card);

-- Quando a pessoa foi avisada de um card pela última vez, por quem o oferece: publicar a mesma troca de novo não repete o aviso.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_wish_alert (
    fk_id_user UUID NOT NULL REFERENCES gamification.tb_fortcards_player(fk_id_user) ON DELETE CASCADE,
    fk_id_card INT NOT NULL REFERENCES gamification.tb_fortcards_card(id_card) ON DELETE CASCADE,
    fk_id_owner UUID NOT NULL REFERENCES gamification.tb_fortcards_player(fk_id_user) ON DELETE CASCADE,
    alerted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_user, fk_id_card, fk_id_owner)
);

ALTER TABLE gamification.tb_fortcards_notice DROP CONSTRAINT IF EXISTS tb_fortcards_notice_kind_check;
ALTER TABLE gamification.tb_fortcards_notice ADD CONSTRAINT tb_fortcards_notice_kind_check CHECK (kind IN ('trade', 'wish', 'bonus', 'quest', 'story', 'manual'));
ALTER TABLE gamification.tb_fortcards_notice_rule DROP CONSTRAINT IF EXISTS tb_fortcards_notice_rule_kind_check;
ALTER TABLE gamification.tb_fortcards_notice_rule ADD CONSTRAINT tb_fortcards_notice_rule_kind_check CHECK (kind IN ('trade', 'wish', 'bonus', 'quest', 'story'));
INSERT INTO gamification.tb_fortcards_notice_rule (kind) VALUES ('wish') ON CONFLICT DO NOTHING;

INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, min_access_level, requires_worker)
SELECT m.id_module, '/desejos', ARRAY['/desejo']::text[], 'Cards que a pessoa quer, com aviso quando um entra para troca', 'community', 'community', FALSE
FROM bot_engine.tb_bot b JOIN bot_engine.tb_module m ON m.fk_id_bot = b.id_bot AND m.code = 'trocas'
WHERE b.category = 'Coleção de Cards'
ON CONFLICT (fk_id_module, command_trigger) DO NOTHING;

-- Só o texto original: uma descrição escrita no painel fica como está.
UPDATE bot_engine.tb_command c SET description = 'Regulamento das ações promocionais'
FROM bot_engine.tb_module m JOIN bot_engine.tb_bot b ON b.id_bot = m.fk_id_bot
WHERE m.id_module = c.fk_id_module AND b.category = 'Sorteios' AND c.command_trigger = '/regulamento' AND c.description = 'Regulamento dos sorteios';
