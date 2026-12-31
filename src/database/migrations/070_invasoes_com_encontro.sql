-- Jogos: o rival que cai de verdade no fim da gravação, as corridas de treino, as missões de invasão e a correção dos placares da revisão 4.
ALTER TABLE gamification.tb_game_ghost ADD COLUMN IF NOT EXISTS is_dead BOOLEAN NOT NULL DEFAULT FALSE;
-- Corrida feita pelo sistema: não é de ninguém, e o jogo diz isso.
ALTER TABLE gamification.tb_game_ghost ADD COLUMN IF NOT EXISTS is_training BOOLEAN NOT NULL DEFAULT FALSE;

-- O placar e os pontos de antes de uma correção (`npm run db:fix-game-scores`). Nulos em quase todas.
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS original_score INT;
ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS original_points INT;

ALTER TABLE gamification.tb_fortcards_quest DROP CONSTRAINT IF EXISTS tb_fortcards_quest_kind_check;
ALTER TABLE gamification.tb_fortcards_quest ADD CONSTRAINT tb_fortcards_quest_kind_check CHECK (kind IN (
    'start', 'album', 'cards', 'star', 'join', 'pack', 'receive', 'crew', 'shop', 'evolve', 'trade', 'offer', 'wanted', 'mark', 'favorite', 'like', 'liked',
    'accounts', 'twitch', 'live_coupon', 'live_star', 'follow',
    'game_run', 'game_day', 'game_score', 'game_distance', 'game_metres', 'game_stage', 'game_coin', 'game_elemental', 'game_legend', 'game_prize', 'game_skin',
    'game_word', 'game_invade', 'game_overtake', 'game_win'));

-- Exemplos, desligados: a equipe confere a recompensa e liga os que quiser.
INSERT INTO gamification.tb_fortcards_quest (kind, title, description, target, reward_coin, reward_amount, is_active, display_order, repeat_unit, repeat_every)
SELECT kind, title, description, target, 'vbuck', amount, FALSE, 910 + position, 'day', 1 FROM (VALUES
  ('game_invade', 'Visita surpresa', 'Invada 1 corrida no jogo.', 1, 200, 1),
  ('game_overtake', 'Poeira para trás', 'Passe 2 rivais nas invasões.', 2, 300, 2),
  ('game_win', 'Último de pé', 'Vença 1 invasão no jogo.', 1, 400, 3)) sample(kind, title, description, target, amount, position)
WHERE NOT EXISTS (SELECT 1 FROM gamification.tb_fortcards_quest q WHERE q.kind = sample.kind);
