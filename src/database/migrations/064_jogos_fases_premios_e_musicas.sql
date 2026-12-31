-- Jogos: prêmios achados na pista, músicas, mostrar ou não no site, missões do FortCards ligadas aos jogos e seção própria no painel. Aditiva e repetível.

ALTER TABLE gamification.tb_game ADD COLUMN IF NOT EXISTS is_on_site BOOLEAN NOT NULL DEFAULT TRUE;
COMMENT ON COLUMN gamification.tb_game.is_on_site IS 'Desligado, o jogo some do site e continua no Telegram.';

ALTER TABLE gamification.tb_game_run ADD COLUMN IF NOT EXISTS stage INT;    -- Fase a que chegou; a primeira é a zero

-- O que a pessoa achou na pista. Fica mesmo depois de a partida ser apagada: é de onde vieram cards que estão no álbum.
CREATE TABLE IF NOT EXISTS gamification.tb_game_prize (
    id_prize BIGSERIAL PRIMARY KEY,
    fk_id_run UUID REFERENCES gamification.tb_game_run(id_run) ON DELETE SET NULL,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    kind VARCHAR(10) NOT NULL CHECK (kind IN ('coupon', 'star', 'card')),
    amount INT NOT NULL CHECK (amount > 0),
    fk_id_card INT REFERENCES gamification.tb_fortcards_card(id_card) ON DELETE CASCADE,
    paid_at TIMESTAMPTZ,                    -- Nulo enquanto a partida espera a conferência
    taken_at TIMESTAMPTZ,                   -- A equipe recusou a partida depois
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_game_prize_user ON gamification.tb_game_prize (fk_id_user, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_game_prize_run ON gamification.tb_game_prize (fk_id_run);

-- Músicas compradas com pontos, como os personagens.
CREATE TABLE IF NOT EXISTS gamification.tb_game_track (
    fk_game VARCHAR(30) NOT NULL REFERENCES gamification.tb_game(code) ON DELETE CASCADE,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    track_key VARCHAR(30) NOT NULL,
    price INT NOT NULL CHECK (price > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_game, fk_id_user, track_key)
);

-- Os nomes das moedas são os do FortCards. Só troca a descrição que ninguém editou.
UPDATE gamification.tb_game SET description = 'Corra pelas ilhas flutuantes, desvie dos obstáculos e capture os elementais: cada um dá um poder diferente. Os pontos viram personagens, músicas e moedas do FortCards.'
WHERE code = 'infinito' AND description = 'Corra pelas ilhas flutuantes, desvie dos obstáculos e capture os elementais: cada um dá um poder diferente. Os pontos viram cupons, estrelas e V-Bucks do FortCards.';

ALTER TABLE gamification.tb_fortcards_quest DROP CONSTRAINT IF EXISTS tb_fortcards_quest_kind_check;
ALTER TABLE gamification.tb_fortcards_quest ADD CONSTRAINT tb_fortcards_quest_kind_check CHECK (kind IN (
    'start', 'album', 'cards', 'star', 'join', 'pack', 'receive', 'crew', 'shop', 'evolve', 'trade', 'offer', 'wanted', 'mark', 'favorite', 'like', 'liked',
    'accounts', 'twitch', 'live_coupon', 'live_star', 'follow',
    'game_run', 'game_day', 'game_score', 'game_distance', 'game_metres', 'game_stage', 'game_coin', 'game_elemental', 'game_legend', 'game_prize', 'game_skin'));

-- Exemplos, desligados: a equipe confere a recompensa e liga os que quiser.
INSERT INTO gamification.tb_fortcards_quest (kind, title, description, target, reward_coin, reward_amount, is_active, display_order, repeat_unit, repeat_every)
SELECT kind, title, description, target, coin, amount, FALSE, 900 + position, unit, 1 FROM (VALUES
    (1, 'game_run', 'Corredor do dia', 'Complete 3 corridas no jogo hoje.', 3, 'coupon', 1, 'day'),
    (2, 'game_elemental', 'Caçador de elementais', 'Capture 30 elementais nas corridas desta semana.', 30, 'coupon', 2, 'week'),
    (3, 'game_stage', 'Volta ao mundo', 'Chegue à fase 5 numa corrida só.', 5, 'star', 1, NULL),
    (4, 'game_distance', 'Maratona', 'Corra 2.000 metros sem cair.', 2000, 'star', 1, NULL),
    (5, 'game_legend', 'Achado lendário', 'Capture uma Rocha do Vazio.', 1, 'coupon', 3, NULL)
) example(position, kind, title, description, target, coin, amount, unit)
WHERE NOT EXISTS (SELECT 1 FROM gamification.tb_fortcards_quest WHERE kind LIKE 'game\_%');

-- Os jogos ganham uma seção no menu; as páginas dela vêm do painel. Só na primeira vez.
UPDATE iam.tb_permission SET label = 'Visão geral', section = 'JOGOS', sort_order = 77, description = 'Jogos do Telegram e do site: fases, personagens, loja, músicas, prêmios, textos, arquivos e partidas suspeitas'
WHERE code = 'games.manage' AND section = 'COMUNIDADE';
