-- FortCards: missão de conectar a Twitch, avisos de troca com a imagem e os botões, e o comando de teste /html. Aditiva e repetível.

-- `accounts` conta qualquer login (Telegram, Google ou Twitch); `twitch` só se cumpre com a Twitch ligada.
ALTER TABLE gamification.tb_fortcards_quest DROP CONSTRAINT IF EXISTS tb_fortcards_quest_kind_check;
ALTER TABLE gamification.tb_fortcards_quest ADD CONSTRAINT tb_fortcards_quest_kind_check CHECK (kind IN (
    'start', 'album', 'cards', 'star', 'join', 'pack', 'receive', 'crew', 'shop', 'evolve', 'trade', 'offer', 'wanted', 'mark', 'favorite', 'like', 'liked',
    'accounts', 'twitch', 'live_coupon', 'live_star', 'follow'));

-- A troca de que o aviso fala: no privado, ele leva a imagem dela e, se ainda dá para decidir, os botões.
ALTER TABLE gamification.tb_fortcards_notice ADD COLUMN IF NOT EXISTS fk_id_trade UUID REFERENCES gamification.tb_fortcards_trade(id_trade) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_fortcards_notice_trade ON gamification.tb_fortcards_notice (fk_id_trade) WHERE fk_id_trade IS NOT NULL;

-- Missões que pediam a Twitch pelo título, mas aceitavam qualquer conta. A que o sistema criou pede "duas contas" e fica como está.
-- Só na primeira vez: depois disso, quem decide o tipo é o painel.
DO $$
BEGIN
IF NOT EXISTS (SELECT 1 FROM bot_engine.tb_command WHERE command_trigger = '/html') THEN
    UPDATE gamification.tb_fortcards_quest SET kind = 'twitch', target = 1
    WHERE kind = 'accounts' AND title ILIKE '%twitch%' AND title NOT ILIKE '%google%' AND title NOT ILIKE '%telegram%';
END IF;
END $$;

-- O Telegram só aceita widgets no privado. É um teste: só os administradores do bot veem o comando.
INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, min_access_level, requires_worker, is_private_only)
SELECT m.id_module, '/html', ARRAY[]::text[], 'Teste: a animação de abrir o pacotinho dentro do Telegram', 'admin', 'admin', FALSE, TRUE
FROM bot_engine.tb_bot b JOIN bot_engine.tb_module m ON m.fk_id_bot = b.id_bot
WHERE b.category = 'Coleção de Cards' AND EXISTS (SELECT 1 FROM bot_engine.tb_command c WHERE c.fk_id_module = m.id_module AND c.command_trigger = '/card')
ON CONFLICT (fk_id_module, command_trigger) DO NOTHING;
