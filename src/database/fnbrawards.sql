-- ==============================================================================
-- FORTNITE BRASIL - SCHEMA: FNBR AWARDS
-- Descrição: Eventos de premiação da comunidade, categorias, indicados (com
-- suporte a texto, imagem ou vídeo do YouTube), cédulas e votos autenticados.
-- ==============================================================================

DROP SCHEMA IF EXISTS fnbrawards CASCADE;
CREATE SCHEMA fnbrawards;

-- 1. Eventos / Edições da premiação
CREATE TABLE fnbrawards.tb_event (
    id_event SERIAL PRIMARY KEY,
    slug VARCHAR(80) NOT NULL UNIQUE,
    year SMALLINT NOT NULL CHECK (year BETWEEN 2017 AND 2100),
    title VARCHAR(150) NOT NULL,
    subtitle VARCHAR(300),
    description TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'open', 'closed', 'archived')),
    is_featured BOOLEAN NOT NULL DEFAULT FALSE,
    results_published BOOLEAN NOT NULL DEFAULT FALSE,
    allow_vote_edit BOOLEAN NOT NULL DEFAULT FALSE,
    require_telegram BOOLEAN NOT NULL DEFAULT TRUE,
    voting_starts_at TIMESTAMPTZ,
    voting_ends_at TIMESTAMPTZ,
    cover_image_url TEXT,
    legacy_respondents INT CHECK (legacy_respondents IS NULL OR legacy_respondents >= 0),
    source_note TEXT,
    created_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT ck_awards_event_window CHECK (
        voting_starts_at IS NULL OR voting_ends_at IS NULL OR voting_ends_at > voting_starts_at
    )
);

CREATE UNIQUE INDEX uk_awards_event_featured ON fnbrawards.tb_event (is_featured) WHERE is_featured;
CREATE INDEX idx_awards_event_status_year ON fnbrawards.tb_event (status, year DESC, id_event DESC);

-- 2. Categorias de cada evento (com suporte opcional a mídia: imagem ou YouTube)
CREATE TABLE fnbrawards.tb_category (
    id_category SERIAL PRIMARY KEY,
    fk_id_event INT NOT NULL REFERENCES fnbrawards.tb_event(id_event) ON DELETE CASCADE,
    slug VARCHAR(80) NOT NULL,
    title VARCHAR(150) NOT NULL,
    short_title VARCHAR(80) NOT NULL,
    description TEXT,
    icon_index SMALLINT CHECK (icon_index IS NULL OR icon_index BETWEEN 0 AND 5),
    selection_mode VARCHAR(20) NOT NULL DEFAULT 'single'
        CHECK (selection_mode IN ('single', 'multiple')),
    max_selections SMALLINT CHECK (max_selections IS NULL OR max_selections >= 1),
    allow_other BOOLEAN NOT NULL DEFAULT FALSE,
    other_label VARCHAR(100),
    media_type VARCHAR(16) NOT NULL DEFAULT 'none'
        CHECK (media_type IN ('none', 'image', 'youtube')),
    media_url TEXT,
    media_caption VARCHAR(255),
    sort_order INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_awards_category_event_slug UNIQUE (fk_id_event, slug),
    CONSTRAINT ck_awards_category_media CHECK (
        (media_type = 'none' AND media_url IS NULL)
        OR (media_type IN ('image', 'youtube') AND media_url IS NOT NULL AND LENGTH(BTRIM(media_url)) > 0)
    )
);

CREATE INDEX idx_awards_category_event ON fnbrawards.tb_category (fk_id_event, sort_order, id_category);

-- 3. Indicados dentro de cada categoria (com suporte opcional a mídia individual: imagem ou YouTube)
CREATE TABLE fnbrawards.tb_nominee (
    id_nominee SERIAL PRIMARY KEY,
    fk_id_category INT NOT NULL REFERENCES fnbrawards.tb_category(id_category) ON DELETE CASCADE,
    slug VARCHAR(120) NOT NULL,
    name VARCHAR(180) NOT NULL,
    detail VARCHAR(300),
    group_label VARCHAR(100),
    media_type VARCHAR(16) NOT NULL DEFAULT 'none'
        CHECK (media_type IN ('none', 'image', 'youtube')),
    media_url TEXT,
    media_caption VARCHAR(255),
    legacy_votes INT NOT NULL DEFAULT 0 CHECK (legacy_votes >= 0),
    sort_order INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_awards_nominee_category_slug UNIQUE (fk_id_category, slug),
    CONSTRAINT ck_awards_nominee_media CHECK (
        (media_type = 'none' AND media_url IS NULL)
        OR (media_type IN ('image', 'youtube') AND media_url IS NOT NULL AND LENGTH(BTRIM(media_url)) > 0)
    )
);

CREATE INDEX idx_awards_nominee_category ON fnbrawards.tb_nominee (fk_id_category, sort_order, id_nominee);

-- 4. Cédula de votação (uma por membro por evento)
CREATE TABLE fnbrawards.tb_ballot (
    id_ballot SERIAL PRIMARY KEY,
    fk_id_event INT NOT NULL REFERENCES fnbrawards.tb_event(id_event) ON DELETE CASCADE,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_awards_ballot_event_user UNIQUE (fk_id_event, fk_id_user)
);

CREATE INDEX idx_awards_ballot_event ON fnbrawards.tb_ballot (fk_id_event, submitted_at DESC);

-- 5. Votos individuais por categoria/indicado (ou opção livre "Outro")
CREATE TABLE fnbrawards.tb_vote (
    id_vote BIGSERIAL PRIMARY KEY,
    fk_id_ballot INT NOT NULL REFERENCES fnbrawards.tb_ballot(id_ballot) ON DELETE CASCADE,
    fk_id_event INT NOT NULL REFERENCES fnbrawards.tb_event(id_event) ON DELETE CASCADE,
    fk_id_category INT NOT NULL REFERENCES fnbrawards.tb_category(id_category) ON DELETE CASCADE,
    fk_id_nominee INT REFERENCES fnbrawards.tb_nominee(id_nominee) ON DELETE CASCADE,
    other_text VARCHAR(150),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT ck_awards_vote_target CHECK (
        (fk_id_nominee IS NOT NULL AND other_text IS NULL)
        OR (fk_id_nominee IS NULL AND other_text IS NOT NULL AND LENGTH(BTRIM(other_text)) > 0)
    )
);

CREATE UNIQUE INDEX uk_awards_vote_nominee
    ON fnbrawards.tb_vote (fk_id_ballot, fk_id_category, fk_id_nominee)
    WHERE fk_id_nominee IS NOT NULL;
CREATE UNIQUE INDEX uk_awards_vote_other
    ON fnbrawards.tb_vote (fk_id_ballot, fk_id_category)
    WHERE fk_id_nominee IS NULL;
CREATE INDEX idx_awards_vote_event_category ON fnbrawards.tb_vote (fk_id_event, fk_id_category, fk_id_nominee);
