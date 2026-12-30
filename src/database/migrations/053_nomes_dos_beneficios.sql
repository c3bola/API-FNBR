-- Nomes dos benefícios do Clubinho escritos no painel. Guarda só o que difere do original (club-benefit-texts.ts).
ALTER TABLE economy.tb_cash_config ADD COLUMN IF NOT EXISTS benefit_texts JSONB NOT NULL DEFAULT '{}';
