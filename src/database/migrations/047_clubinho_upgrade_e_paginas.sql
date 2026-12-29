-- Upgrade de plano, página do Clubinho nos sites, seção própria no painel e narração das páginas do álbum.
-- Aditiva e repetível: a versão anterior da API ignora as colunas e continua aceitando `vip.view` em todas as rotas do Clubinho.

-- Narração de cada página do álbum: endereço de um áudio enviado pelo painel.
ALTER TABLE gamification.tb_fortcards_story_page ADD COLUMN IF NOT EXISTS narration_url VARCHAR(200);

-- Upgrade: paga só a diferença dos dias que faltam e não muda a validade.
ALTER TABLE economy.tb_subscription_transaction ADD COLUMN IF NOT EXISTS is_upgrade BOOLEAN NOT NULL DEFAULT FALSE;
COMMENT ON COLUMN economy.tb_subscription_transaction.is_upgrade IS 'Difference paid to change to a more expensive plan. Does not extend the subscription.';

-- Página do Clubinho: { "elementario": bool, "fortcards": bool, "intro": texto }. Vazia, não aparece em nenhum site.
ALTER TABLE economy.tb_cash_config ADD COLUMN IF NOT EXISTS site_page JSONB NOT NULL DEFAULT '{}';

-- Comando /upgrade. Efêmero, como os outros da assinatura.
INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, min_access_level, requires_worker)
SELECT m.id_module, '/upgrade', ARRAY[]::text[], 'Muda para um plano maior pagando só a diferença', 'community', 'community', FALSE
FROM bot_engine.tb_bot b JOIN bot_engine.tb_module m ON m.fk_id_bot = b.id_bot AND m.code = 'clubinho'
WHERE b.category = 'Sorteios'
ON CONFLICT (fk_id_module, command_trigger) DO NOTHING;

-- Seção CLUBINHO no menu do painel. Quem já abria o Clubinho recebe todas as páginas, uma única vez: tirar uma depois não é desfeito aqui.
DO $$
BEGIN
IF NOT EXISTS (SELECT 1 FROM iam.tb_permission WHERE code = 'vip.plans') THEN
    UPDATE iam.tb_permission SET label = 'Assinantes', section = 'CLUBINHO', sort_order = 61, description = 'Assinaturas, validade, título e benefícios de cada pessoa'
     WHERE code = 'vip.view';
    INSERT INTO iam.tb_permission (code, label, section, route, icon, sort_order, category, description) VALUES
    ('vip.plans',      'Planos e benefícios', 'CLUBINHO', '/vip/planos',      'Layers',     62, 'economy_mgmt', 'Preço, cotas e benefícios de cada plano'),
    ('vip.payments',   'Pagamentos Pix',      'CLUBINHO', '/vip/pagamentos',  'CreditCard', 63, 'economy_mgmt', 'Pix recebidos pelo Mercado Pago e contas pagadoras'),
    ('vip.cash',       'Caixa',               'CLUBINHO', '/vip/caixa',       'Wallet',     64, 'economy_mgmt', 'Caixa do Clubinho, divisão e chave Pix'),
    ('vip.promotions', 'Divulgações',         'CLUBINHO', '/vip/divulgacoes', 'Megaphone',  65, 'economy_mgmt', 'Divulgações feitas pelos assinantes'),
    ('vip.site',       'Página nos sites',    'CLUBINHO', '/vip/site',        'Globe',      66, 'economy_mgmt', 'Mostra ou esconde a página do Clubinho no Elementário e no FortCards');

    INSERT INTO iam.tb_role_permission (fk_id_role, fk_id_permission)
    SELECT r.id_role, p.id_permission FROM iam.tb_role r CROSS JOIN iam.tb_permission p
     WHERE r.is_admin AND p.code IN ('vip.plans', 'vip.payments', 'vip.cash', 'vip.promotions', 'vip.site')
    ON CONFLICT DO NOTHING;

    INSERT INTO iam.tb_user_permission (fk_id_user, fk_id_permission, target_type, target_id)
    SELECT DISTINCT g.fk_id_user, p.id_permission, 'global', NULL FROM iam.tb_user_permission g
      JOIN iam.tb_permission old ON old.id_permission = g.fk_id_permission AND old.code = 'vip.view'
     CROSS JOIN iam.tb_permission p
     WHERE g.target_type = 'global' AND p.code IN ('vip.plans', 'vip.payments', 'vip.cash', 'vip.promotions', 'vip.site');
END IF;
END $$;
