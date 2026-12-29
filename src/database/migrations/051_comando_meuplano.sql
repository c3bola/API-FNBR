-- Bot do Clubinho: /meuplano mostra o plano da pessoa e o que ele dá. Efêmero, como os outros da assinatura.
-- Aditiva e repetível.

INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, min_access_level, requires_worker)
SELECT m.id_module, '/meuplano', ARRAY[]::text[], 'Mostra o seu plano do Clubinho e os benefícios dele', 'community', 'community', FALSE
FROM bot_engine.tb_bot b JOIN bot_engine.tb_module m ON m.fk_id_bot = b.id_bot AND m.code = 'clubinho'
WHERE b.category = 'Sorteios'
ON CONFLICT (fk_id_module, command_trigger) DO NOTHING;
