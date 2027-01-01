-- Jogos: a subida do segredo. Zero não entrou, um entrou, dois chegou ao alto (`SECRET` do motor).
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS secret SMALLINT NOT NULL DEFAULT 0;

ALTER TABLE gamification.tb_fortcards_quest DROP CONSTRAINT IF EXISTS tb_fortcards_quest_kind_check;
ALTER TABLE gamification.tb_fortcards_quest ADD CONSTRAINT tb_fortcards_quest_kind_check CHECK (kind IN (
    'start', 'album', 'cards', 'star', 'join', 'pack', 'receive', 'crew', 'shop', 'evolve', 'trade', 'offer', 'wanted', 'mark', 'favorite', 'like', 'liked',
    'accounts', 'twitch', 'live_coupon', 'live_star', 'follow',
    'game_run', 'game_day', 'game_score', 'game_distance', 'game_metres', 'game_stage', 'game_coin', 'game_elemental', 'game_legend', 'game_prize', 'game_skin',
    'game_word', 'game_invade', 'game_overtake', 'game_win', 'game_secret'));

-- Exemplo, desligado: a equipe confere a recompensa e liga. Uma vez só, e sem contar como se faz.
INSERT INTO gamification.tb_fortcards_quest (kind, title, description, target, reward_coin, reward_amount, is_active, display_order)
SELECT 'game_secret', 'O segredo do infinito', 'Descubra o segredo da Corrida Infinita.', 1, 'star', 1, FALSE, 914
WHERE NOT EXISTS (SELECT 1 FROM gamification.tb_fortcards_quest q WHERE q.kind = 'game_secret');
