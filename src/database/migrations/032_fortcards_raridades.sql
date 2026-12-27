-- FortCards: raridade própria do card e raridades editadas no painel.
-- Aditiva e repetível; a versão anterior da API não lê a coluna nem a tabela.

-- O catálogo é reescrito todo dia, então a escolha do painel fica no card.
ALTER TABLE gamification.tb_fortcards_card ADD COLUMN IF NOT EXISTS rarity_key VARCHAR(30);
COMMENT ON COLUMN gamification.tb_fortcards_card.rarity_key IS 'Raridade escolhida no painel. NULL segue a do catálogo de cosméticos.';

-- Só o que mudou em cada raridade. Os valores originais estão no código (fortcards.rarities.ts), e uma coluna NULL vale o original.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_rarity (
    rarity_key VARCHAR(30) PRIMARY KEY,
    name VARCHAR(40),
    seal VARCHAR(14),                       -- Texto do selo do card
    icon VARCHAR(16),                       -- Emoji das listas do bot
    glow VARCHAR(7),                        -- Luz atrás da skin
    base VARCHAR(7),                        -- Cor principal
    deep VARCHAR(7),                        -- Painel dos textos
    line VARCHAR(7),                        -- Traços e borda
    background_url TEXT,
    frame_url TEXT,
    gradient_url TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO iam.tb_permission (code, label, section, route, icon, sort_order, category, description) VALUES
('fortcards.rarities', 'Raridades', 'FORTCARDS', '/fortcards/raridades', 'Diamond', 74, 'community_mgmt', 'Nome, selo, cores e artes de cada raridade dos cards')
ON CONFLICT (code) DO NOTHING;

INSERT INTO iam.tb_role_permission (fk_id_role, fk_id_permission)
SELECT r.id_role, p.id_permission FROM iam.tb_role r CROSS JOIN iam.tb_permission p WHERE r.is_admin AND p.code = 'fortcards.rarities'
ON CONFLICT DO NOTHING;
