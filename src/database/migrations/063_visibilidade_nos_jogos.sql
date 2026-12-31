-- Aparecer ou não nos rankings dos jogos, escolhido dentro do jogo. Nulo segue o que a pessoa escolheu para os rankings do Elementário. Aditiva e repetível.
ALTER TABLE gamification.tb_game_player ADD COLUMN IF NOT EXISTS show_in_ranking BOOLEAN;
