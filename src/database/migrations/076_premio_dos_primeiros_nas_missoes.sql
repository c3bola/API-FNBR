-- FortCards: uma missão pode ter um prêmio que só as primeiras pessoas levam. Aditiva e repetível.
ALTER TABLE gamification.tb_fortcards_quest
    ADD COLUMN IF NOT EXISTS first_count INT NOT NULL DEFAULT 0 CHECK (first_count >= 0),
    ADD COLUMN IF NOT EXISTS first_coin VARCHAR(10) NOT NULL DEFAULT 'star' CHECK (first_coin IN ('coupon', 'star', 'vbuck')),
    ADD COLUMN IF NOT EXISTS first_amount INT NOT NULL DEFAULT 1 CHECK (first_amount > 0),
    ADD COLUMN IF NOT EXISTS first_given INT NOT NULL DEFAULT 0;
COMMENT ON COLUMN gamification.tb_fortcards_quest.first_count IS 'Quantas pessoas levam o prêmio dos primeiros, no lugar da recompensa comum. Zero = não há.';
COMMENT ON COLUMN gamification.tb_fortcards_quest.first_given IS 'Quantos já foram entregues. Nunca diminui, nem quando a pessoa apaga a conta: cada um sai uma vez só.';
-- Zero: só os primeiros ganham, e a missão sai do ar quando os prêmios acabam.
ALTER TABLE gamification.tb_fortcards_quest DROP CONSTRAINT IF EXISTS tb_fortcards_quest_reward_amount_check;
ALTER TABLE gamification.tb_fortcards_quest ADD CONSTRAINT tb_fortcards_quest_reward_amount_check CHECK (reward_amount > 0 OR (reward_amount = 0 AND first_count > 0));
ALTER TABLE gamification.tb_fortcards_quest_done ADD COLUMN IF NOT EXISTS first_at TIMESTAMPTZ;
COMMENT ON COLUMN gamification.tb_fortcards_quest_done.first_at IS 'Quando a pessoa levou o prêmio dos primeiros.';
