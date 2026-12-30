-- Missão de seguir um canal escolhido: vale também para streamers fora do Clubinho, que só permitem conferir os seguidores.
ALTER TABLE gamification.tb_fortcards_streamer ADD COLUMN IF NOT EXISTS can_give_cards BOOLEAN NOT NULL DEFAULT TRUE;
COMMENT ON COLUMN gamification.tb_fortcards_streamer.can_give_cards IS 'The channel was connected with the permission to create rewards. False when only the check of followers was allowed.';
COMMENT ON COLUMN gamification.tb_fortcards_quest.chat IS 'Onde a pessoa precisa ficar. Missão de participar: @usuario ou ID do Telegram, com o bot administrador. Missão de seguir: twitch:<ID do canal>, ou nulo para qualquer canal do Clubinho.';
