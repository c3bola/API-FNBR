-- Permissões filhas: liberam parte de uma tela sem virar outro item do menu. O menu mostra só a mãe (o Elementário uma vez)
-- e a tela de acesso mostra as filhas dentro dela. Quem tem a mãe continua abrindo a tela inteira.
-- Aditiva e repetível. A versão anterior da API ignora a coluna nova; os textos mudam só se ninguém os tiver trocado.

ALTER TABLE iam.tb_permission
    ADD COLUMN IF NOT EXISTS fk_id_parent INT REFERENCES iam.tb_permission(id_permission) ON DELETE CASCADE;

UPDATE iam.tb_permission child SET fk_id_parent = parent.id_permission
FROM iam.tb_permission parent
WHERE parent.code = 'elementario.manage'
  AND child.code IN ('elementario.catalog', 'elementario.covers', 'elementario.calendar', 'elementario.combos')
  AND child.fk_id_parent IS DISTINCT FROM parent.id_permission;

-- O nome do item volta a ser só "Elementário"; cada filha fica com o nome da aba.
UPDATE iam.tb_permission SET label = 'Elementário', description = 'Todas as abas do Elementário'
WHERE code = 'elementario.manage' AND label = 'Elementário — Todas as abas';

UPDATE iam.tb_permission SET label = SUBSTRING(label FROM LENGTH('Elementário — ') + 1)
WHERE code IN ('elementario.catalog', 'elementario.covers', 'elementario.calendar', 'elementario.combos')
  AND label LIKE 'Elementário — %';
