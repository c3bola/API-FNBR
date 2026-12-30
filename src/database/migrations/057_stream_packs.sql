-- Cada resgate da live é um pacotinho: os cards seguem o plano de quem resgata, e a cota do streamer perde só um.
ALTER TABLE gamification.tb_fortcards_stream_redemption ADD COLUMN IF NOT EXISTS extra_cards INT[] NOT NULL DEFAULT '{}';
COMMENT ON COLUMN gamification.tb_fortcards_stream_redemption.extra_cards IS 'The other cards of the same pack, besides fk_id_card.';

-- O overlay mostra o pacotinho inteiro: `[{"cardId": 1, "amount": 2}]`, e entre quais números foi o sorteio da quantidade.
ALTER TABLE gamification.tb_fortcards_stream_event ADD COLUMN IF NOT EXISTS extra_cards JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE gamification.tb_fortcards_stream_event ADD COLUMN IF NOT EXISTS min_cards INT NOT NULL DEFAULT 1;
ALTER TABLE gamification.tb_fortcards_stream_event ADD COLUMN IF NOT EXISTS max_cards INT NOT NULL DEFAULT 1;

-- "Sou streamer", escolhido pela pessoa: só assim o canal da Twitch aparece no perfil público dos sites.
ALTER TABLE gamification.tb_elemental_user_config ADD COLUMN IF NOT EXISTS is_streamer BOOLEAN NOT NULL DEFAULT FALSE;

-- Missões da Twitch: ligar as contas, resgatar na live e seguir o canal de quem assina o Clubinho.
ALTER TABLE gamification.tb_fortcards_quest DROP CONSTRAINT IF EXISTS tb_fortcards_quest_kind_check;
ALTER TABLE gamification.tb_fortcards_quest ADD CONSTRAINT tb_fortcards_quest_kind_check CHECK (kind IN (
    'start', 'album', 'cards', 'star', 'join', 'pack', 'receive', 'crew', 'shop', 'evolve', 'trade', 'offer', 'wanted', 'mark', 'favorite', 'like', 'liked',
    'accounts', 'live_coupon', 'live_star', 'follow'));
ALTER TABLE gamification.tb_fortcards_streamer ADD COLUMN IF NOT EXISTS can_read_follows BOOLEAN NOT NULL DEFAULT FALSE;
COMMENT ON COLUMN gamification.tb_fortcards_streamer.can_read_follows IS 'The streamer allowed the API to check who follows the channel.';

-- Só o que a Twitch confirmou para quem abriu as missões.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_stream_follow (
    fk_id_streamer UUID NOT NULL REFERENCES gamification.tb_fortcards_streamer(fk_id_user) ON DELETE CASCADE ON UPDATE CASCADE,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_streamer, fk_id_user)
);
CREATE INDEX IF NOT EXISTS idx_stream_follow_user ON gamification.tb_fortcards_stream_follow (fk_id_user);

-- Prontas e desligadas: a equipe confere a recompensa e liga no painel.
INSERT INTO gamification.tb_fortcards_quest (code, kind, title, description, target, reward_coin, reward_amount, is_active, display_order, is_retroactive) VALUES
('tw_contas',  'accounts',    'Conectar as suas contas',        'Ligue pelo menos duas contas (Telegram, Google ou Twitch) em Configurações, Contas conectadas, no site.', 2, 'coupon', 1, FALSE, 90, TRUE),
('tw_cupom',   'live_coupon', 'Resgatar um cupom em uma live',   'Na live de um streamer do Clubinho, troque os seus Pontos do Canal por um pacotinho de cupom.',          1, 'coupon', 1, FALSE, 91, FALSE),
('tw_estrela', 'live_star',   'Resgatar uma estrela em uma live', 'Na live de um streamer do Clubinho, troque os seus Pontos do Canal por um pacotinho de estrela.',        1, 'coupon', 1, FALSE, 92, FALSE),
('tw_seguir',  'follow',      'Seguir um canal do Clubinho',    'Siga na Twitch o canal de um membro do Clubinho e confira de novo. A sua Twitch precisa estar ligada.',   1, 'coupon', 1, FALSE, 93, TRUE)
ON CONFLICT (code) DO NOTHING;
