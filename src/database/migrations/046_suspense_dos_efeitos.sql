-- Suspense antes de o card aparecer no site e efeitos mais fortes para os lendários e as evoluções.
-- Aditiva e repetível: a versão anterior da API ignora a coluna e continua tocando os mesmos efeitos.
DO $$
BEGIN
IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'gamification' AND table_name = 'tb_fortcards_effect' AND column_name = 'suspense_ms') THEN
    ALTER TABLE gamification.tb_fortcards_effect ADD COLUMN suspense_ms INT NOT NULL DEFAULT 0 CHECK (suspense_ms BETWEEN 0 AND 6000);

    -- Só os que vêm com o sistema e que ninguém mudou no painel: cada linha é comparada com o valor de fábrica da migração 029.
    UPDATE gamification.tb_fortcards_effect e
       SET description = novo.description, designs = novo.designs, colors = novo.colors, intensity = novo.intensity, duration_ms = novo.duration_ms, entrance = novo.entrance,
           has_shake = TRUE, has_flash = TRUE, suspense_ms = novo.suspense_ms, updated_at = NOW()
      FROM (VALUES
        ('ouro', ARRAY['rays','sparks'], ARRAY['#ffb84a','#ffe0a0','#ffffff'], 75, 3800, 'drop', TRUE,
         'O card carrega no escuro, explode em ouro e uma chuva de brilho cai atrás dele.', ARRAY['supernova','rays','goldrain'], ARRAY['#ffb84a','#ffe0a0','#ffffff','#ff8a1f'], 95, 6000, 'burst', 2600),
        ('ascensao', ARRAY['rays','starfall'], ARRAY['#00ffb4','#00e1e6','#ffffff'], 75, 4200, 'spin', FALSE,
         'Um redemoinho de luz se fecha e se abre em raios. A primeira evolução.', ARRAY['vortex','supernova','rays'], ARRAY['#00ffb4','#00e1e6','#ffffff'], 85, 5400, 'burst', 2200),
        ('tempestade', ARRAY['portal','storm'], ARRAY['#7b5cff','#00e1e6','#ffffff'], 85, 5200, 'spin', TRUE,
         'Relâmpagos, um redemoinho e uma explosão. A segunda evolução.', ARRAY['vortex','storm','supernova'], ARRAY['#7b5cff','#00e1e6','#ffffff'], 95, 6400, 'burst', 2800),
        ('ponto-zero', ARRAY['portal','storm','fireworks'], ARRAY['#00e1e6','#00ffb4','#ffffff','#ffe264'], 100, 6500, 'spin', TRUE,
         'Portal, explosão e fogos, depois do maior suspense. As evoluções finais.', ARRAY['portal','supernova','fireworks'], ARRAY['#00e1e6','#00ffb4','#ffffff','#ffe264'], 100, 7800, 'burst', 3400)
      ) AS novo(code, old_designs, old_colors, old_intensity, old_duration, old_entrance, old_shake, description, designs, colors, intensity, duration_ms, entrance, suspense_ms)
     WHERE e.code = novo.code AND e.designs = novo.old_designs AND e.colors = novo.old_colors AND e.intensity = novo.old_intensity AND e.duration_ms = novo.old_duration
       AND e.entrance = novo.old_entrance AND e.has_shake = novo.old_shake AND e.has_flash;
END IF;
END $$;
