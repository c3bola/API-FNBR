-- FortCards: evolução dos cards pelos estilos da skin e gerenciador de efeitos do site.
-- Aditiva e repetível; a versão anterior da API não lê as tabelas novas.

-- Evolução ----------------------------------------------------------------------------------------------------
-- Evoluir gasta cópias. Quem gastou todas continua com o card no álbum, com zero cópias, para não perder o lugar dele na coleção.
ALTER TABLE gamification.tb_fortcards_album DROP CONSTRAINT IF EXISTS tb_fortcards_album_amount_check;
ALTER TABLE gamification.tb_fortcards_album ADD CONSTRAINT tb_fortcards_album_amount_check CHECK (amount >= 0);

-- Estilos de cada card, na ordem da evolução. O estágio 1 é o próprio card. Preenchida pela API a partir do catálogo.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_style (
    fk_id_card INT NOT NULL REFERENCES gamification.tb_fortcards_card(id_card) ON DELETE CASCADE,
    stage INT NOT NULL CHECK (stage >= 2),
    code VARCHAR(80) NOT NULL,                         -- Canal e opção no jogo: Material:Mat2
    name VARCHAR(150) NOT NULL,
    image_url TEXT NOT NULL,
    PRIMARY KEY (fk_id_card, stage)
);

-- Estilos que a pessoa já liberou. A quantidade zera quando as cópias viram o estágio seguinte, e o estilo continua liberado.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_evolved (
    fk_id_user UUID NOT NULL REFERENCES gamification.tb_fortcards_player(fk_id_user) ON DELETE CASCADE,
    fk_id_card INT NOT NULL,
    stage INT NOT NULL,
    amount INT NOT NULL CHECK (amount >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_user, fk_id_card, stage),
    FOREIGN KEY (fk_id_card, stage) REFERENCES gamification.tb_fortcards_style(fk_id_card, stage) ON DELETE RESTRICT
);

-- Histórico: cada evolução apaga cópias, então fica registrado o que foi gasto.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_evolution (
    id_evolution BIGSERIAL PRIMARY KEY,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_card INT NOT NULL REFERENCES gamification.tb_fortcards_card(id_card) ON DELETE RESTRICT,
    stage INT NOT NULL,
    spent INT NOT NULL CHECK (spent > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_fortcards_evolution_user ON gamification.tb_fortcards_evolution (fk_id_user, id_evolution DESC);

INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, min_access_level, requires_worker)
SELECT m.id_module, '/evoluir', ARRAY['/evolucao']::text[], 'Junta cópias de um card e libera o próximo estilo da skin', 'community', 'community', FALSE
FROM bot_engine.tb_bot b JOIN bot_engine.tb_module m ON m.fk_id_bot = b.id_bot AND m.code = 'colecao'
WHERE b.category = 'Coleção de Cards'
ON CONFLICT (fk_id_module, command_trigger) DO NOTHING;

-- Efeitos -----------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_effect (
    id_effect SERIAL PRIMARY KEY,
    code VARCHAR(40) UNIQUE,                           -- Só nos que vêm com o sistema
    name VARCHAR(60) NOT NULL,
    description VARCHAR(200) NOT NULL DEFAULT '',
    designs TEXT[] NOT NULL CHECK (CARDINALITY(designs) BETWEEN 1 AND 3), -- Desenhos somados, na ordem em que são pintados
    colors TEXT[] NOT NULL CHECK (CARDINALITY(colors) BETWEEN 1 AND 5),
    intensity INT NOT NULL DEFAULT 60 CHECK (intensity BETWEEN 10 AND 100),
    duration_ms INT NOT NULL DEFAULT 3000 CHECK (duration_ms BETWEEN 1000 AND 10000),
    entrance VARCHAR(10) NOT NULL DEFAULT 'flip',      -- Como o card aparece
    has_shake BOOLEAN NOT NULL DEFAULT FALSE,
    has_flash BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Qual efeito toca em cada momento. Sem linha, ou com um efeito desligado, vale a regra mais geral.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_effect_rule (
    moment VARCHAR(40) PRIMARY KEY,
    fk_id_effect INT NOT NULL REFERENCES gamification.tb_fortcards_effect(id_effect) ON DELETE CASCADE
);

-- Só na primeira vez: repetir a migração não desfaz o que mudou no painel.
DO $$
BEGIN
IF NOT EXISTS (SELECT 1 FROM gamification.tb_fortcards_effect) THEN
    INSERT INTO gamification.tb_fortcards_effect (code, name, description, designs, colors, intensity, duration_ms, entrance, has_shake, has_flash) VALUES
    ('brilho',      'Brilho FortCards',      'Faíscas nas cores do logo. O efeito de todo card novo.',        ARRAY['sparks'],                       ARRAY['#00e1e6','#00ffb4','#ffffff'],           55, 2600, 'flip',  FALSE, FALSE),
    ('confete',     'Confete',               'Chuva de papel picado, para comemorar.',                        ARRAY['confetti'],                     ARRAY['#00e1e6','#00ffb4','#ffe264','#ff6b9d'], 60, 3600, 'zoom',  FALSE, FALSE),
    ('eco',         'Eco',                   'Um pulso discreto para as repetidas.',                          ARRAY['shockwave'],                    ARRAY['#9fb3b5','#00e1e6'],                     30, 1600, 'rise',  FALSE, FALSE),
    ('estrelas',    'Chuva de estrelas',     'Estrelas cadentes atrás do card.',                              ARRAY['starfall'],                     ARRAY['#ffffff','#c86bff','#e6bcff'],           60, 3200, 'flip',  FALSE, FALSE),
    ('ouro',        'Ouro lendário',         'Raios de luz e faíscas douradas.',                              ARRAY['rays','sparks'],                ARRAY['#ffb84a','#ffe0a0','#ffffff'],           75, 3800, 'drop',  TRUE,  TRUE),
    ('nevasca',     'Nevasca',               'Neve soprada de lado e um brilho gelado.',                      ARRAY['blizzard'],                     ARRAY['#ffffff','#c8f1ff','#7fd4f5'],           75, 3600, 'rise',  FALSE, FALSE),
    ('erupcao',     'Erupção',               'Brasas e labaredas que sobem da base.',                         ARRAY['inferno'],                      ARRAY['#ff5a1f','#ffa13d','#ffe08a'],           80, 3600, 'rise',  TRUE,  FALSE),
    ('cubo',        'Fragmentos do Cubo',    'Estilhaços giratórios de energia sombria.',                     ARRAY['cubes','shockwave'],            ARRAY['#8a1b92','#ff6be8','#5b2bd6'],           70, 3600, 'spin',  TRUE,  FALSE),
    ('holograma',   'Holograma',             'O card é montado por linhas de luz.',                           ARRAY['hologram'],                     ARRAY['#00e1e6','#7ff6ff'],                     70, 2800, 'glitch', FALSE, FALSE),
    ('heroico',     'Impacto heroico',       'Ondas de choque e clarão de quadrinhos.',                       ARRAY['shockwave','rays'],             ARRAY['#ff3b3b','#ffe264','#ffffff'],           70, 2800, 'drop',  TRUE,  TRUE),
    ('fogos',       'Fogos de artifício',    'Explosões coloridas para os cards especiais.',                  ARRAY['fireworks'],                    ARRAY['#ffe264','#00ffb4','#00e1e6','#ff6b9d'], 80, 4600, 'zoom',  FALSE, TRUE),
    ('pulso',       'Pulso de evolução',     'Anéis de energia que avisam: o card pode evoluir.',             ARRAY['shockwave','sparks'],           ARRAY['#00ffb4','#00e1e6'],                     70, 3000, 'none',  FALSE, FALSE),
    ('ascensao',    'Ascensão',              'Raios de luz e estrelas. A primeira evolução.',                 ARRAY['rays','starfall'],              ARRAY['#00ffb4','#00e1e6','#ffffff'],           75, 4200, 'spin',  FALSE, TRUE),
    ('tempestade',  'Tempestade',            'Relâmpagos e um portal. A segunda evolução.',                   ARRAY['portal','storm'],               ARRAY['#7b5cff','#00e1e6','#ffffff'],           85, 5200, 'spin',  TRUE,  TRUE),
    ('ponto-zero',  'Ponto Zero',            'Portal, relâmpagos e fogos ao mesmo tempo. As evoluções finais.', ARRAY['portal','storm','fireworks'], ARRAY['#00e1e6','#00ffb4','#ffffff','#ffe264'], 100, 6500, 'spin', TRUE,  TRUE);

    INSERT INTO gamification.tb_fortcards_effect_rule (moment, fk_id_effect)
    SELECT rule.moment, e.id_effect FROM (VALUES
      ('new', 'brilho'), ('repeated', 'eco'), ('special', 'fogos'), ('rarity:Uncommon', 'confete'), ('rarity:Epic', 'estrelas'), ('rarity:Legendary', 'ouro'),
      ('rarity:CreatorCollabSeries', 'confete'), ('rarity:MarvelSeries', 'heroico'), ('rarity:DCUSeries', 'heroico'), ('rarity:PlatformSeries', 'holograma'),
      ('rarity:ColumbusSeries', 'holograma'), ('rarity:FrozenSeries', 'nevasca'), ('rarity:LavaSeries', 'erupcao'), ('rarity:ShadowSeries', 'cubo'), ('rarity:CUBESeries', 'cubo'),
      ('ready', 'pulso'), ('evolve:2', 'ascensao'), ('evolve:3', 'tempestade'), ('evolve:4', 'ponto-zero')
    ) AS rule(moment, code) JOIN gamification.tb_fortcards_effect e ON e.code = rule.code;
END IF;
END $$;

INSERT INTO iam.tb_permission (code, label, section, route, icon, sort_order, category, description) VALUES
('fortcards.effects', 'Efeitos', 'FORTCARDS', '/fortcards/efeitos', 'Sparkles', 73, 'community_mgmt', 'Efeitos do site ao receber e ao evoluir um card')
ON CONFLICT (code) DO NOTHING;

INSERT INTO iam.tb_role_permission (fk_id_role, fk_id_permission)
SELECT r.id_role, p.id_permission FROM iam.tb_role r CROSS JOIN iam.tb_permission p WHERE r.is_admin AND p.code = 'fortcards.effects'
ON CONFLICT DO NOTHING;
