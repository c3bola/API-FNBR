-- Apoiadores e combos no Elementário, comando /combo do FortMe e avisos repetíveis do Mercado Pago.
-- Aditiva e repetível; compatível com a versão anterior da API, do gateway e do image-worker.

-- ------------------------------------------------------------------------------
-- Mercado Pago: avisos que podem ser repetidos e devoluções
-- ------------------------------------------------------------------------------
ALTER TABLE economy.tb_mp_pix_payment ADD COLUMN IF NOT EXISTS notify_attempts INT NOT NULL DEFAULT 0;
ALTER TABLE economy.tb_mp_pix_payment ADD COLUMN IF NOT EXISTS last_notify_at TIMESTAMPTZ;   -- Reserva: impede dois envios ao mesmo tempo
ALTER TABLE economy.tb_mp_pix_payment ADD COLUMN IF NOT EXISTS reversed_at TIMESTAMPTZ;      -- Devolução ou contestação
ALTER TABLE economy.tb_mp_pix_payment DROP CONSTRAINT IF EXISTS tb_mp_pix_payment_status_check;
ALTER TABLE economy.tb_mp_pix_payment ADD CONSTRAINT tb_mp_pix_payment_status_check CHECK (status IN (
    'received', 'awaiting_choice', 'confirmed', 'awaiting_admin', 'unmatched', 'ambiguous', 'ignored', 'refunded'));
CREATE INDEX IF NOT EXISTS idx_mp_pix_notify ON economy.tb_mp_pix_payment (created_at) WHERE notified_at IS NULL;

-- ------------------------------------------------------------------------------
-- Códigos de apoiador da comunidade
-- ------------------------------------------------------------------------------
DO $$
BEGIN
    IF to_regclass('economy.tb_supporter_code') IS NULL THEN
        CREATE TABLE economy.tb_supporter_code (
            id_supporter_code SERIAL PRIMARY KEY,
            code VARCHAR(40) NOT NULL,              -- Como se digita na loja do Fortnite
            owner_name VARCHAR(80) NOT NULL,
            description VARCHAR(200) NOT NULL DEFAULT '',
            image_url VARCHAR(500),
            link_url VARCHAR(500),
            placements TEXT[] NOT NULL DEFAULT '{supporters}'
                CHECK (placements <@ ARRAY['supporters', 'footer', 'combos', 'card']),  -- Onde aparece
            sort_order INT NOT NULL DEFAULT 0,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE UNIQUE INDEX uk_supporter_code ON economy.tb_supporter_code (LOWER(code));
        -- Código da arte de referência. Só entra na criação: apagar pelo painel não o traz de volta.
        INSERT INTO economy.tb_supporter_code (code, owner_name, placements)
        VALUES ('C3BOLA', 'C3bola', ARRAY['supporters', 'footer', 'combos', 'card']);
    END IF;
END $$;

-- ------------------------------------------------------------------------------
-- Combos: todos os gerados ficam como histórico; o site mostra só os publicados por membros do Clubinho
-- ------------------------------------------------------------------------------
DROP INDEX IF EXISTS cosmetics.uk_combo_user_name;
ALTER TABLE cosmetics.tb_combo ADD COLUMN IF NOT EXISTS fk_id_bot VARCHAR(50) REFERENCES bot_engine.tb_bot(id_bot) ON DELETE SET NULL;
ALTER TABLE cosmetics.tb_combo ADD COLUMN IF NOT EXISTS fk_id_comunidade UUID REFERENCES community.tb_comunidade(id_comunidade) ON DELETE SET NULL;
ALTER TABLE cosmetics.tb_combo ADD COLUMN IF NOT EXISTS rarity_key VARCHAR(30) NOT NULL DEFAULT 'Common';
ALTER TABLE cosmetics.tb_combo ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ;
ALTER TABLE cosmetics.tb_combo ADD COLUMN IF NOT EXISTS hidden_at TIMESTAMPTZ;               -- Retirado do site pela equipe
ALTER TABLE cosmetics.tb_combo ADD COLUMN IF NOT EXISTS fk_id_hidden_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL;
ALTER TABLE cosmetics.tb_combo ADD COLUMN IF NOT EXISTS image_url VARCHAR(500);              -- Desenhada depois da publicação
ALTER TABLE cosmetics.tb_combo ADD COLUMN IF NOT EXISTS image_attempts INT NOT NULL DEFAULT 0;
ALTER TABLE cosmetics.tb_combo_item ADD COLUMN IF NOT EXISTS is_auto BOOLEAN NOT NULL DEFAULT FALSE;  -- Escolhido pelo bot
CREATE INDEX IF NOT EXISTS idx_combo_created ON cosmetics.tb_combo (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_combo_user ON cosmetics.tb_combo (fk_id_user);
CREATE INDEX IF NOT EXISTS idx_combo_published ON cosmetics.tb_combo (published_at DESC) WHERE published_at IS NOT NULL;

-- As fotos do site saem em JPEG, bem menores que o PNG da prévia.
ALTER TABLE bot_engine.tb_render_preview ADD COLUMN IF NOT EXISTS output VARCHAR(4) NOT NULL DEFAULT 'png' CHECK (output IN ('png', 'jpeg'));

-- ------------------------------------------------------------------------------
-- Comando /combo no FortMe e nas cópias dele
-- ------------------------------------------------------------------------------
INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, min_access_level, requires_worker)
SELECT m.id_module, '/combo', ARRAY['/combos', '/skincombo'], 'Monta um combo com uma skin e quatro itens', 'community', 'community', TRUE
FROM bot_engine.tb_bot b JOIN bot_engine.tb_module m ON m.fk_id_bot = b.id_bot AND m.code = 'skins'
WHERE COALESCE(b.fk_id_source_bot, b.id_bot) = 'fortme'
ON CONFLICT (fk_id_module, command_trigger) DO NOTHING;
