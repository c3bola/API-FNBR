-- Correções pedidas pela equipe em 20/12/2026. Aditiva e repetível; a API e o gateway anteriores continuam funcionando com ela.

-- ---- Raridade por variação. A do elemental continua gravada só para a versão anterior da API ----
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_schema = 'gamification' AND table_name = 'tb_elemental_variant' AND column_name = 'rarity') THEN
        ALTER TABLE gamification.tb_elemental_variant ADD COLUMN rarity VARCHAR(20)
            CHECK (rarity IN ('comum', 'incomum', 'raro', 'epico', 'lendario', 'mitico'));
        UPDATE gamification.tb_elemental_variant v SET rarity = s.rarity
        FROM gamification.tb_elemental_sprite s WHERE s.id_elemental_sprite = v.fk_id_sprite AND s.rarity IS NOT NULL;
    END IF;
END $$;

-- ---- Comandos da equipe que voltam ao Telegram, também nas cópias dos bots ----
DO $$
DECLARE
    v_first BOOLEAN := NOT EXISTS (
        SELECT 1 FROM bot_engine.tb_command c JOIN bot_engine.tb_module m ON m.id_module = c.fk_id_module
        WHERE m.fk_id_bot = 'guardaoi' AND c.command_trigger = '/extra' AND c.min_access_level = 'admin');
BEGIN
    INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, description, access_level, min_access_level)
    SELECT m.id_module, v.trigger, v.description, 'admin', 'admin'
    FROM (VALUES
        ('sorteio', 'clubinho', '/sub', 'Registra o pagamento de uma assinatura'),
        ('guardaoi', 'geral', '/extra', 'Salva uma resposta rápida'),
        ('guardaoi', 'geral', '/extradel', 'Remove uma resposta rápida')
    ) AS v(family, module, trigger, description)
    JOIN bot_engine.tb_bot b ON COALESCE(b.fk_id_source_bot, b.id_bot) = v.family OR (v.family = 'guardaoi' AND b.id_bot = 'ioguard')
    JOIN bot_engine.tb_module m ON m.fk_id_bot = b.id_bot AND m.code = v.module
    ON CONFLICT (fk_id_module, command_trigger) DO UPDATE SET access_level = 'admin', min_access_level = 'admin', is_custom = FALSE;

    -- No bot antigo só a equipe via a lista. O painel pode liberar de novo, por isso o piso não muda e isto roda uma vez.
    IF v_first THEN
        UPDATE bot_engine.tb_command SET access_level = 'admin', updated_at = NOW()
        WHERE command_trigger = '/extralist' AND NOT is_custom AND access_level = 'community';
    END IF;
END $$;

-- ---- Texto enviado em cada log, para a equipe poder editá-lo pelo painel ----
ALTER TABLE bot_engine.tb_bot_event ADD COLUMN IF NOT EXISTS message_html TEXT;
ALTER TABLE bot_engine.tb_bot_event ADD COLUMN IF NOT EXISTS message_markup JSONB;
ALTER TABLE bot_engine.tb_bot_event ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;
ALTER TABLE bot_engine.tb_bot_event ADD COLUMN IF NOT EXISTS fk_id_edited_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL;

-- ---- Histórico do bot antigo: registro para consulta, que não prova punição em vigor ----
ALTER TABLE community.tb_moderation_action ADD COLUMN IF NOT EXISTS is_legacy BOOLEAN NOT NULL DEFAULT FALSE;

-- ---- Denúncia entre assinantes do Clubinho: os dois ficam silenciados até o atendimento ----
ALTER TABLE community.tb_moderation_action DROP CONSTRAINT IF EXISTS tb_moderation_action_source_check;
ALTER TABLE community.tb_moderation_action ADD CONSTRAINT tb_moderation_action_source_check CHECK (source IN (
    'manual', 'panel', 'auto-warn', 'auto-ban-blacklist', 'auto-detection', 'auto-ban-elsewhere', 'rules', 'vip-vote', 'club-conflict'));

-- ---- Acesso ao painel liberado pessoa a pessoa ----
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM iam.tb_permission WHERE code = 'bots.manage') THEN
        INSERT INTO iam.tb_permission (code, label, section, route, icon, sort_order, category, description)
        VALUES ('bots.manage', 'Bots', 'BOTS', '/bots', 'Bot', 90, 'bot_admin', 'Configuração de um bot específico, liberada bot a bot');

        -- Quem já administrava começa com o que tinha, agora em liberações individuais que o SuperAdmin pode retirar.
        INSERT INTO iam.tb_user_permission (fk_id_user, fk_id_permission, target_type, target_id)
        SELECT u.id_user, p.id_permission, 'global', NULL
        FROM iam.tb_user u JOIN iam.tb_role r ON r.id_role = u.fk_id_role AND r.is_admin AND NOT r.is_owner
        JOIN iam.tb_role_permission rp ON rp.fk_id_role = r.id_role
        JOIN iam.tb_permission p ON p.id_permission = rp.fk_id_permission AND p.section <> 'BOTS'
        WHERE NOT EXISTS (SELECT 1 FROM iam.tb_user_permission g WHERE g.fk_id_user = u.id_user);
        INSERT INTO iam.tb_user_permission (fk_id_user, fk_id_permission, target_type, target_id)
        SELECT u.id_user, p.id_permission, 'bot', b.id_bot
        FROM iam.tb_user u JOIN iam.tb_role r ON r.id_role = u.fk_id_role AND r.is_admin AND NOT r.is_owner
        JOIN iam.tb_permission p ON p.code = 'bots.manage'
        JOIN bot_engine.tb_bot b ON b.is_active
        ON CONFLICT DO NOTHING;
    END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_user_permission_user ON iam.tb_user_permission (fk_id_user);

-- Banner e rodapé de cada temporada. Só para quem nunca teve um tema: as escolhas feitas no painel continuam valendo.
INSERT INTO gamification.tb_elemental_season_theme (fk_id_season, version, config, is_published)
SELECT s.id_season, 1, jsonb_build_object('preset', v.preset, 'tagline', NULL, 'focus', v.focus, 'characters', TRUE), TRUE
FROM (VALUES ('C7T3', 'praia', 85), ('C7T4', 'neon', 70), ('C7T5', 'tesouro', 70)) AS v(code, preset, focus)
JOIN gamification.tb_elemental_season s ON s.code = v.code
WHERE NOT EXISTS (SELECT 1 FROM gamification.tb_elemental_season_theme t WHERE t.fk_id_season = s.id_season);
