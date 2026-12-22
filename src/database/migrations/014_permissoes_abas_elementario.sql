-- Abas do Elementário liberadas uma a uma na tela de acesso. `elementario.manage` continua abrindo todas, então quem já
-- tinha o Elementário não perde nada. No menu, o texto antes de " — " é o nome do item; o resto aparece só na tela de acesso.
-- Aditiva e repetível; compatível com a versão anterior da API, que só conhece `elementario.manage`.

INSERT INTO iam.tb_permission (code, label, section, route, icon, sort_order, category, description) VALUES
('elementario.catalog',  'Elementário — Elementais e temporadas', 'COMUNIDADE', '/elementario', 'Sparkles', 75, 'community_mgmt',
 'Abas Elementais, Categorias, Temporadas, Ativação em massa e Programadas'),
('elementario.covers',   'Elementário — Capas do Jardim',         'COMUNIDADE', '/elementario', 'Sparkles', 75, 'community_mgmt',
 'Aba Capas do Jardim: as capas que o site e o bot mostram'),
('elementario.calendar', 'Elementário — Calendário e notícias',   'COMUNIDADE', '/elementario', 'Sparkles', 75, 'community_mgmt',
 'Aba Calendário: eventos e notícias publicados no site e avisados pelo bot'),
('elementario.combos',   'Elementário — Combos',                  'COMUNIDADE', '/elementario', 'Sparkles', 75, 'community_mgmt',
 'Aba Combos: publicar ou retirar os combos montados no site e no /combo')
ON CONFLICT (code) DO NOTHING;

-- O item antigo passa a dizer o que libera, se ninguém tiver trocado o texto.
UPDATE iam.tb_permission SET label = 'Elementário — Todas as abas'
WHERE code = 'elementario.manage' AND label = 'Elementário';

INSERT INTO iam.tb_role_permission (fk_id_role, fk_id_permission)
SELECT r.id_role, p.id_permission FROM iam.tb_role r CROSS JOIN iam.tb_permission p
WHERE r.is_admin AND p.code IN ('elementario.catalog', 'elementario.covers', 'elementario.calendar', 'elementario.combos')
ON CONFLICT DO NOTHING;
