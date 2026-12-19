-- Visual das páginas da temporada no Elementário. Aditiva e repetível.
-- Cada salvamento é uma versão; o site usa só a publicada. Sem versão publicada, vale o visual padrão do site.
CREATE TABLE IF NOT EXISTS gamification.tb_elemental_season_theme (
    id_theme SERIAL PRIMARY KEY,
    fk_id_season INT NOT NULL REFERENCES gamification.tb_elemental_season(id_season) ON DELETE CASCADE,
    version INT NOT NULL,
    config JSONB NOT NULL,                  -- { preset, tagline, focus, characters }
    is_published BOOLEAN NOT NULL DEFAULT FALSE,
    fk_id_created_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_season_theme_version UNIQUE (fk_id_season, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS uk_season_theme_published ON gamification.tb_elemental_season_theme (fk_id_season) WHERE is_published;
