-- ==============================================================================
-- Migração idempotente: Gestão do Elementário (Etapa 5)
-- Seguro para rodar em bancos já em produção (não apaga nem sobrescreve dados).
-- ==============================================================================

-- 1. Formato do mosaico por temporada
ALTER TABLE gamification.tb_elemental_season
    ADD COLUMN IF NOT EXISTS mosaic_config JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 2. Agendamento de ativação/desativação de elementais em uma ou várias temporadas
CREATE TABLE IF NOT EXISTS gamification.tb_elemental_activation_schedule (
    id_schedule UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    title VARCHAR(120),
    season_ids INT[] NOT NULL CHECK (array_length(season_ids, 1) >= 1),
    variant_ids INT[] NOT NULL CHECK (array_length(variant_ids, 1) >= 1),
    is_available BOOLEAN NOT NULL DEFAULT TRUE,
    scheduled_for TIMESTAMPTZ NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'executed', 'cancelled')),
    executed_at TIMESTAMPTZ,
    fk_created_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_elemental_schedule_pending
    ON gamification.tb_elemental_activation_schedule (scheduled_for)
    WHERE status = 'pending';

-- 3. Permissão / item de navegação do menu "Elementário" no painel administrativo
INSERT INTO iam.tb_permission (code, label, section, route, icon, sort_order, category, description)
VALUES (
    'elementario.manage',
    'Elementário',
    'COMUNIDADE',
    '/elementario',
    'Sparkles',
    75,
    'community_mgmt',
    'Gestão completa do site Elementário: temporadas, mosaico, ativações e calendário'
)
ON CONFLICT (code) DO UPDATE
SET label = EXCLUDED.label,
    section = EXCLUDED.section,
    route = EXCLUDED.route,
    icon = EXCLUDED.icon,
    sort_order = EXCLUDED.sort_order,
    description = EXCLUDED.description;

INSERT INTO iam.tb_role_permission (fk_id_role, fk_id_permission)
SELECT r.id_role, p.id_permission
FROM iam.tb_role r
JOIN iam.tb_permission p ON p.code = 'elementario.manage'
WHERE r.is_admin
ON CONFLICT DO NOTHING;
