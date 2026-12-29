-- FortCards: mais tipos de missão, missões que se repetem e com data, vários cards por pacotinho, curtidas nos álbuns e o comando /loja.
-- Aditiva e repetível; a versão anterior da API ignora as colunas novas e segue gravando sem elas.

-- Missões -----------------------------------------------------------------------------------------------------
ALTER TABLE gamification.tb_fortcards_quest
    ALTER COLUMN kind TYPE VARCHAR(20),
    ADD COLUMN IF NOT EXISTS repeat_unit VARCHAR(5) CHECK (repeat_unit IN ('hour', 'day', 'week', 'month')),
    ADD COLUMN IF NOT EXISTS repeat_every INT NOT NULL DEFAULT 1 CHECK (repeat_every BETWEEN 1 AND 365),
    ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS ends_at TIMESTAMPTZ;
ALTER TABLE gamification.tb_fortcards_quest DROP CONSTRAINT IF EXISTS tb_fortcards_quest_kind_check;
ALTER TABLE gamification.tb_fortcards_quest ADD CONSTRAINT tb_fortcards_quest_kind_check CHECK (kind IN (
    'start', 'album', 'cards', 'star', 'join', 'pack', 'receive', 'crew', 'shop', 'evolve', 'trade', 'offer', 'wanted', 'mark', 'favorite', 'like', 'liked'));
COMMENT ON COLUMN gamification.tb_fortcards_quest.repeat_unit IS 'De quanto em quanto tempo a missão volta. NULL = uma vez só.';
COMMENT ON COLUMN gamification.tb_fortcards_quest.starts_at IS 'Quando ela entra no ar. O que a pessoa fez antes não conta. NULL = já está.';
COMMENT ON COLUMN gamification.tb_fortcards_quest.ends_at IS 'Quando ela sai do ar. NULL = sem prazo.';

ALTER TABLE gamification.tb_fortcards_quest_done
    ADD COLUMN IF NOT EXISTS period_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS times INT NOT NULL DEFAULT 1 CHECK (times > 0);
COMMENT ON COLUMN gamification.tb_fortcards_quest_done.period_at IS 'Numa missão que se repete, o começo do último período cumprido.';
COMMENT ON COLUMN gamification.tb_fortcards_quest_done.times IS 'Quantas vezes a pessoa já cumpriu a missão.';

-- Pacotinhos --------------------------------------------------------------------------------------------------
ALTER TABLE gamification.tb_fortcards_statement ADD COLUMN IF NOT EXISTS extra_cards INT[] NOT NULL DEFAULT '{}';
COMMENT ON COLUMN gamification.tb_fortcards_statement.extra_cards IS 'Os outros cards do mesmo pacotinho, além do que está em reference.';
ALTER TABLE gamification.tb_fortcards_locked_card ADD COLUMN IF NOT EXISTS extra_cards INT[] NOT NULL DEFAULT '{}';
COMMENT ON COLUMN gamification.tb_fortcards_locked_card.extra_cards IS 'Os outros cards do mesmo pacotinho que também saíram do álbum e voltam com ele.';

-- Curtidas ----------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_album_like (
    fk_id_user UUID NOT NULL REFERENCES gamification.tb_fortcards_player(fk_id_user) ON DELETE CASCADE,
    fk_id_owner UUID NOT NULL REFERENCES gamification.tb_fortcards_player(fk_id_user) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_user, fk_id_owner),
    CHECK (fk_id_user <> fk_id_owner)
);
COMMENT ON TABLE gamification.tb_fortcards_album_like IS 'Quem curtiu o álbum de quem. Uma curtida por pessoa.';
CREATE INDEX IF NOT EXISTS idx_fortcards_album_like_owner ON gamification.tb_fortcards_album_like (fk_id_owner);

-- Comando -----------------------------------------------------------------------------------------------------
INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, min_access_level, requires_worker)
SELECT m.id_module, '/loja', ARRAY[]::text[], 'Mostra as skins da Loja de hoje e compra os cards com V-Bucks da coleção', 'community', 'community', FALSE
FROM bot_engine.tb_bot b JOIN bot_engine.tb_module m ON m.fk_id_bot = b.id_bot AND m.code = 'colecao'
WHERE b.category = 'Coleção de Cards'
ON CONFLICT (fk_id_module, command_trigger) DO NOTHING;
