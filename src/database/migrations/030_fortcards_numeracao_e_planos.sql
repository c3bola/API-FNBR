-- FortCards: numeração dos cards em ordem de lançamento e skins do Clube conforme o plano do Clubinho.
-- Aditiva e repetível. A versão anterior da API continua funcionando: quem renumera os cards é a versão nova, uma única vez, ao iniciar.

-- Numeração ---------------------------------------------------------------------------------------------------
-- O número acompanha o card em todas as tabelas. Sem isto, trocá-lo deixaria álbuns, trocas e agendamentos para trás.
DO $$
DECLARE link RECORD;
BEGIN
  FOR link IN
    SELECT conrelid::regclass AS source, conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
    WHERE contype = 'f' AND confupdtype <> 'c'
      AND confrelid IN ('gamification.tb_fortcards_card'::regclass, 'gamification.tb_fortcards_style'::regclass)
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I %s ON UPDATE CASCADE', link.source, link.conname, link.conname, link.definition);
  END LOOP;
END $$;

-- De qual número para qual. Com alguma linha, a renumeração já foi feita e não se repete.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_renumbering (
    old_number INT PRIMARY KEY,
    new_number INT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Skins do Clube por plano ------------------------------------------------------------------------------------
-- Quantas a pessoa recebe por mês. Os planos que já existem começam com o que valia para todos, no ajuste do FortCards.
DO $$
DECLARE monthly INT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'economy' AND table_name = 'tb_club_plan_version' AND column_name = 'card_quota') THEN
    ALTER TABLE economy.tb_club_plan_version ADD COLUMN card_quota INT NOT NULL DEFAULT 1 CHECK (card_quota BETWEEN 0 AND 31);
    SELECT LEAST(31, GREATEST(1, (config_data->'cards'->>'crewPerMonth')::int)) INTO monthly
    FROM bot_engine.tb_bot WHERE id_bot = 'fortcards' AND config_data->'cards'->>'crewPerMonth' ~ '^\d{1,3}$';
    IF monthly IS NOT NULL THEN UPDATE economy.tb_club_plan_version SET card_quota = monthly; END IF;
  END IF;
END $$;

-- Cada plano é também um público dos cards, calculado pela assinatura: uma skin pode sair só para alguns planos.
ALTER TABLE gamification.tb_fortcards_audience ADD COLUMN IF NOT EXISTS fk_id_plan INT UNIQUE REFERENCES economy.tb_club_plan(id_plan) ON DELETE CASCADE;
INSERT INTO gamification.tb_fortcards_audience (code, name, fk_id_plan) SELECT 'plan:' || id_plan, 'plan:' || id_plan, id_plan FROM economy.tb_club_plan ON CONFLICT DO NOTHING;
