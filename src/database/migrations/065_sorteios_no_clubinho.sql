-- Sorteios dentro do Clubinho, com o modo de chances de cada um, e comandos do bot reunidos em /plano, /paguei e /acoes.
-- Aditiva e repetível: a versão anterior da API ignora as colunas novas.

-- Modo e números de um sorteio. Vazio num sorteio aberto, vale o padrão; num já apurado, é da regra anterior.
ALTER TABLE economy.tb_giveaway ADD COLUMN IF NOT EXISTS chances JSONB;
COMMENT ON COLUMN economy.tb_giveaway.chances IS 'Chance mode and its numbers, copied from the default when created. Null in the ones drawn by the old rule.';
ALTER TABLE economy.tb_giveaway ADD COLUMN IF NOT EXISTS counts_in_history BOOLEAN NOT NULL DEFAULT TRUE;
COMMENT ON COLUMN economy.tb_giveaway.counts_in_history IS 'Off, winning or losing it does not change the chances in the next ones.';

-- Padrão dos próximos sorteios. Guarda só o que difere do original.
ALTER TABLE economy.tb_cash_config ADD COLUMN IF NOT EXISTS giveaway_chances JSONB NOT NULL DEFAULT '{}';

-- A página passa para a seção do Clubinho, logo depois dos assinantes.
UPDATE iam.tb_permission SET section = 'CLUBINHO', route = '/vip/sorteios', sort_order = 61, description = 'Ações promocionais, participantes, chances e apuração'
WHERE code = 'giveaways.view' AND route = '/giveaways';
UPDATE iam.tb_permission SET sort_order = 60 WHERE code = 'vip.view' AND sort_order = 61;

DO $$
DECLARE
    v_bot RECORD;
    v_taken TEXT[];
BEGIN
    FOR v_bot IN SELECT id_bot FROM bot_engine.tb_bot WHERE category = 'Sorteios' LOOP
        -- Um comando do painel com o nome de um novo sai do caminho, desligado e com o texto guardado.
        UPDATE bot_engine.tb_command c SET command_trigger = c.command_trigger || '_antigo', is_active = FALSE, updated_at = NOW()
        FROM bot_engine.tb_module m
        WHERE m.id_module = c.fk_id_module AND m.fk_id_bot = v_bot.id_bot AND c.is_custom AND c.command_trigger IN ('/plano', '/paguei', '/acoes');
        UPDATE bot_engine.tb_command c SET aliases = ARRAY(SELECT name FROM UNNEST(c.aliases) name WHERE name NOT IN ('/plano', '/paguei', '/acoes')), updated_at = NOW()
        FROM bot_engine.tb_module m
        WHERE m.id_module = c.fk_id_module AND m.fk_id_bot = v_bot.id_bot AND c.aliases && ARRAY['/plano', '/paguei', '/acoes'];

        -- /meuplano e /assinatura viram um só. Os nomes antigos continuam valendo como atalhos.
        UPDATE bot_engine.tb_command c SET command_trigger = '/plano', updated_at = NOW(), description = 'Seu plano do Clubinho: validade, benefícios e o link do grupo',
               aliases = ARRAY(SELECT DISTINCT name FROM UNNEST(c.aliases || ARRAY['/meuplano', '/assinatura'] || COALESCE((SELECT old.aliases FROM bot_engine.tb_command old
                   WHERE old.fk_id_module = c.fk_id_module AND old.command_trigger = '/assinatura' AND NOT old.is_custom), '{}')::text[]) name)
        FROM bot_engine.tb_module m
        WHERE m.id_module = c.fk_id_module AND m.fk_id_bot = v_bot.id_bot AND c.command_trigger = '/meuplano' AND NOT c.is_custom;

        -- /cadastro e /comprovante também: um comando só para quem já pagou.
        UPDATE bot_engine.tb_command c SET command_trigger = '/paguei', updated_at = NOW(), description = 'Já fez o Pix? Libere a sua assinatura',
               aliases = ARRAY(SELECT DISTINCT name FROM UNNEST(c.aliases || ARRAY['/cadastro', '/comprovante'] || COALESCE((SELECT old.aliases FROM bot_engine.tb_command old
                   WHERE old.fk_id_module = c.fk_id_module AND old.command_trigger = '/comprovante' AND NOT old.is_custom), '{}')::text[]) name)
        FROM bot_engine.tb_module m
        WHERE m.id_module = c.fk_id_module AND m.fk_id_bot = v_bot.id_bot AND c.command_trigger = '/cadastro' AND NOT c.is_custom;

        -- O caixa fica só no painel.
        DELETE FROM bot_engine.tb_command c USING bot_engine.tb_module m
        WHERE m.id_module = c.fk_id_module AND m.fk_id_bot = v_bot.id_bot AND NOT c.is_custom AND c.command_trigger IN ('/assinatura', '/comprovante', '/caixa');

        INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, min_access_level, requires_worker)
        SELECT m.id_module, '/acoes', ARRAY[]::text[], 'Ações promocionais abertas e a sua chance em cada uma', 'community', 'community', FALSE
        FROM bot_engine.tb_module m WHERE m.fk_id_bot = v_bot.id_bot AND m.code = 'sorteios'
        ON CONFLICT (fk_id_module, command_trigger) DO NOTHING;

        SELECT ARRAY_AGG(c.command_trigger) || COALESCE(ARRAY_AGG(alias.name) FILTER (WHERE alias.name IS NOT NULL), '{}') INTO v_taken
        FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module LEFT JOIN LATERAL UNNEST(c.aliases) alias(name) ON TRUE
        WHERE m.fk_id_bot = v_bot.id_bot;
        UPDATE bot_engine.tb_command c SET aliases = c.aliases || ARRAY['/assinar'], updated_at = NOW()
        FROM bot_engine.tb_module m
        WHERE m.id_module = c.fk_id_module AND m.fk_id_bot = v_bot.id_bot AND c.command_trigger = '/pix' AND NOT c.is_custom AND NOT '/assinar' = ANY(v_taken);
    END LOOP;

    UPDATE bot_engine.tb_command c SET description = 'Planos do Clubinho e a chave Pix'
    FROM bot_engine.tb_module m JOIN bot_engine.tb_bot b ON b.id_bot = m.fk_id_bot AND b.category = 'Sorteios'
    WHERE m.id_module = c.fk_id_module AND c.command_trigger = '/pix' AND NOT c.is_custom AND c.description = 'Dados para pagamento';
END $$;
