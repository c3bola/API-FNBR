-- Códigos de apoiador: os jogos viram um lugar com regra própria, como o rodapé dos sites. Sem linha, valem todos os ativos. Aditiva e repetível.
ALTER TABLE economy.tb_supporter_placement DROP CONSTRAINT IF EXISTS tb_supporter_placement_placement_check;
ALTER TABLE economy.tb_supporter_placement ADD CONSTRAINT tb_supporter_placement_placement_check CHECK (placement IN ('supporters', 'footer', 'combos', 'card', 'games'));
