-- Códigos de apoiador: cada lugar onde aparecem tem a sua regra (todos, um fixo, um sorteado ou um grupo escolhido).
-- Aditiva e repetível; compatível com a versão anterior da API, que continua lendo tb_supporter_code.placements.

CREATE TABLE IF NOT EXISTS economy.tb_supporter_placement (
    placement VARCHAR(20) PRIMARY KEY CHECK (placement IN ('supporters', 'footer', 'combos', 'card')),
    -- all: todos os ativos; fixed: o primeiro de code_ids; random: um sorteado de code_ids (vazio: de todos); group: os de code_ids
    mode VARCHAR(10) NOT NULL DEFAULT 'all' CHECK (mode IN ('all', 'fixed', 'random', 'group')),
    code_ids INT[] NOT NULL DEFAULT '{}',                   -- Ordem de exibição: a de tb_supporter_code.sort_order
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    fk_id_updated_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL
);
COMMENT ON TABLE economy.tb_supporter_placement IS 'Which supporter codes each place shows. Replaces tb_supporter_code.placements, kept only for the previous API version.';

-- Na criação, cada lugar mostra os mesmos códigos que mostrava: os marcados para ele.
INSERT INTO economy.tb_supporter_placement (placement, mode, code_ids)
SELECT p.placement, 'group',
       COALESCE((SELECT ARRAY_AGG(c.id_supporter_code ORDER BY c.sort_order, c.id_supporter_code)
                 FROM economy.tb_supporter_code c WHERE p.placement = ANY(c.placements)), '{}')
FROM (VALUES ('supporters'), ('footer'), ('combos'), ('card')) AS p(placement)
ON CONFLICT (placement) DO NOTHING;
