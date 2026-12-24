-- FNBR Awards: categoria "Melhor skin do ano" sem cadastro.
-- Os indicados de uma categoria `year_skins` são todos os trajes do catálogo lançados no ano do evento, mantidos pela API
-- (a cada 6 horas e ao salvar a categoria), cada um com o card do FNBR Awards desenhado pelo Fabric.
-- Aditiva e repetível; a versão anterior da API ignora as colunas novas e continua tratando a categoria como manual.

ALTER TABLE fnbrawards.tb_category ADD COLUMN IF NOT EXISTS nominee_source VARCHAR(16) NOT NULL DEFAULT 'manual';
ALTER TABLE fnbrawards.tb_category DROP CONSTRAINT IF EXISTS ck_awards_category_nominee_source;
ALTER TABLE fnbrawards.tb_category ADD CONSTRAINT ck_awards_category_nominee_source
    CHECK (nominee_source IN ('manual', 'year_skins'));
COMMENT ON COLUMN fnbrawards.tb_category.nominee_source IS
    'manual: indicados cadastrados no painel. year_skins: todos os trajes lançados no ano do evento, sincronizados pela API.';

ALTER TABLE fnbrawards.tb_nominee ADD COLUMN IF NOT EXISTS fk_id_cosmetic INT
    REFERENCES cosmetics.tb_cosmetic(id_cosmetic) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uk_awards_nominee_cosmetic
    ON fnbrawards.tb_nominee (fk_id_category, fk_id_cosmetic) WHERE fk_id_cosmetic IS NOT NULL;

-- A categoria de skins da edição de 2026 passa a ser automática. Indicados já votados continuam (a API nunca os apaga).
UPDATE fnbrawards.tb_category c
   SET nominee_source = 'year_skins', updated_at = CURRENT_TIMESTAMP
  FROM fnbrawards.tb_event e
 WHERE e.id_event = c.fk_id_event
   AND e.year = 2026
   AND c.nominee_source = 'manual'
   AND (c.slug = 'skin' OR c.title ILIKE 'melhor skin%');
