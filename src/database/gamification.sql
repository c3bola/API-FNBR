-- ==============================================================================
-- FORTNITE BRASIL - SCHEMA: GAMIFICATION
-- FortMe: elementais, skins do dia, duelos, fila de imagens e cache de renderização.
-- Elementário (site): perfil público, notícias e calendário.
-- Dependências: iam, community, bot_engine.
-- ==============================================================================
DROP SCHEMA IF EXISTS gamification CASCADE;
CREATE SCHEMA gamification;

-- ------------------------------------------------------------------------------
-- Duelos (/x1)
-- ------------------------------------------------------------------------------
CREATE TABLE gamification.tb_duel (
    id_duel UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    fk_id_comunidade UUID NOT NULL REFERENCES community.tb_comunidade(id_comunidade) ON DELETE CASCADE,
    challenger_id UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    challenged_id UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'finished', 'cancelled')),
    winner_id UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    rejection_reason VARCHAR(50),
    telegram_message_id BIGINT,             -- Mensagem editada quando o duelo expira
    expires_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    cancelled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_duel_players CHECK (challenger_id <> challenged_id)
);

CREATE INDEX idx_duel_community_status ON gamification.tb_duel (fk_id_comunidade, status, created_at);
CREATE INDEX idx_duel_participants_status ON gamification.tb_duel (challenger_id, challenged_id, status);
CREATE INDEX idx_duel_expiry ON gamification.tb_duel (expires_at) WHERE status IN ('pending', 'active');

CREATE TABLE gamification.tb_duel_moves (
    id_duel_move SERIAL PRIMARY KEY,
    fk_id_duel UUID NOT NULL REFERENCES gamification.tb_duel(id_duel) ON DELETE CASCADE,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    move VARCHAR(10) NOT NULL CHECK (move IN ('attack', 'defend', 'flee')),
    move_order SMALLINT NOT NULL,
    round_number SMALLINT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_duel_move_player_round UNIQUE (fk_id_duel, fk_id_user, round_number)
);

-- ------------------------------------------------------------------------------
-- Catálogo de elementais
-- ------------------------------------------------------------------------------
CREATE TABLE gamification.tb_elemental_category (
    id_elemental_category SERIAL PRIMARY KEY,
    code VARCHAR(50) UNIQUE NOT NULL,
    name VARCHAR(50) NOT NULL,
    description TEXT,
    background_url TEXT,                    -- Fundo do card; editável no painel
    card_color CHAR(7) CHECK (card_color ~ '^#[0-9A-Fa-f]{6}$'), -- Cores do mosaico
    panel_color CHAR(7) CHECK (panel_color ~ '^#[0-9A-Fa-f]{6}$'),
    border_color CHAR(7) CHECK (border_color ~ '^#[0-9A-Fa-f]{6}$'),
    progress_color CHAR(7) CHECK (progress_color ~ '^#[0-9A-Fa-f]{6}$'),
    display_order INT NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE gamification.tb_elemental_sprite (
    id_elemental_sprite SERIAL PRIMARY KEY,
    slug VARCHAR(50) UNIQUE NOT NULL,
    name VARCHAR(100) NOT NULL,
    description TEXT,                       -- Dica exibida ao consultar o elemental
    rarity VARCHAR(20) CHECK (rarity IN ('comum', 'incomum', 'raro', 'epico', 'lendario', 'mitico')),
    image_url TEXT,
    telegram_file_id TEXT,
    display_order INT NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Um elemental dentro de uma categoria. Custo, chance e local mudam por categoria.
CREATE TABLE gamification.tb_elemental_variant (
    id_elemental_variant SERIAL PRIMARY KEY,
    fk_id_sprite INT NOT NULL REFERENCES gamification.tb_elemental_sprite(id_elemental_sprite) ON DELETE CASCADE,
    fk_id_category INT NOT NULL REFERENCES gamification.tb_elemental_category(id_elemental_category) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    location VARCHAR(255),
    summon_cost INT CHECK (summon_cost >= 0),
    drop_chance NUMERIC(5,2) CHECK (drop_chance BETWEEN 0 AND 100),
    image_url TEXT,                         -- Arte original, usada nos renders
    telegram_file_id TEXT,
    display_order INT NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_elemental_variant UNIQUE (fk_id_sprite, fk_id_category)
);

CREATE TABLE gamification.tb_elemental_season (
    id_season SERIAL PRIMARY KEY,
    code VARCHAR(20) UNIQUE NOT NULL,       -- Ex: 'C7S4'
    name VARCHAR(100) NOT NULL,
    chapter INT,
    season_number INT,
    description TEXT,                       -- Textos, cor e imagem exibidos no site
    theme_color CHAR(7) CHECK (theme_color ~ '^#[0-9A-Fa-f]{6}$'),
    image_url TEXT,
    mosaic_config JSONB NOT NULL DEFAULT '{}'::jsonb, -- Formato do mosaico da coleção nesta temporada
    is_active BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX uk_elemental_season_active ON gamification.tb_elemental_season (is_active) WHERE is_active;

-- is_available = FALSE significa que o elemental está no cofre naquela temporada.
CREATE TABLE gamification.tb_elemental_season_variant (
    fk_id_season INT NOT NULL REFERENCES gamification.tb_elemental_season(id_season) ON DELETE CASCADE,
    fk_id_variant INT NOT NULL REFERENCES gamification.tb_elemental_variant(id_elemental_variant) ON DELETE CASCADE,
    is_available BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_season, fk_id_variant)
);

-- Ativação/desativação programada de elementais em uma ou várias temporadas.
CREATE TABLE gamification.tb_elemental_activation_schedule (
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

CREATE INDEX idx_elemental_schedule_pending
    ON gamification.tb_elemental_activation_schedule (scheduled_for)
    WHERE status = 'pending';

-- ------------------------------------------------------------------------------
-- Coleção do usuário
-- ------------------------------------------------------------------------------
CREATE TABLE gamification.tb_elemental_collection (
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_variant INT NOT NULL REFERENCES gamification.tb_elemental_variant(id_elemental_variant) ON DELETE CASCADE,
    fk_id_season INT NOT NULL REFERENCES gamification.tb_elemental_season(id_season) ON DELETE CASCADE,
    fk_id_comunidade UUID REFERENCES community.tb_comunidade(id_comunidade) ON DELETE SET NULL,
    is_dominated BOOLEAN NOT NULL DEFAULT FALSE,
    origin VARCHAR(30) NOT NULL DEFAULT 'telegram',
    marked_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_user, fk_id_season, fk_id_variant)
);

CREATE INDEX idx_elemental_collection_variant ON gamification.tb_elemental_collection (fk_id_season, fk_id_variant);
CREATE INDEX idx_elemental_collection_diary ON gamification.tb_elemental_collection (fk_id_comunidade, marked_at DESC);

CREATE TABLE gamification.tb_elemental_user_config (
    fk_id_user UUID PRIMARY KEY REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    help_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    dm_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    mentions_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    fk_id_cover UUID,                       -- Capa escolhida; NULL usa a capa global padrão
    -- Perfil no site. Nasce privado: publicar a coleção é uma escolha da pessoa.
    handle VARCHAR(30) UNIQUE CHECK (handle ~ '^[a-z0-9_]{3,30}$'), -- Endereço público: /u/<handle>
    display_name VARCHAR(50),               -- NULL usa o nome do provedor de login
    avatar_url TEXT,
    is_public BOOLEAN NOT NULL DEFAULT FALSE,
    ranking_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    fk_id_default_season INT REFERENCES gamification.tb_elemental_season(id_season) ON DELETE SET NULL,
    notifications_read_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE gamification.tb_elemental_cover (
    id_cover UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    fk_id_user UUID REFERENCES iam.tb_user(id_user) ON DELETE CASCADE, -- NULL = capa global
    name VARCHAR(100),
    telegram_file_id TEXT,
    source_url TEXT,
    is_default BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    display_order INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_elemental_cover_media CHECK (telegram_file_id IS NOT NULL OR source_url IS NOT NULL)
);

CREATE UNIQUE INDEX uk_elemental_cover_default ON gamification.tb_elemental_cover (fk_id_user) NULLS NOT DISTINCT WHERE is_default;

ALTER TABLE gamification.tb_elemental_user_config
    ADD CONSTRAINT fk_user_config_cover FOREIGN KEY (fk_id_cover)
    REFERENCES gamification.tb_elemental_cover(id_cover) ON DELETE SET NULL;

-- sender ajudou receiver.
CREATE TABLE gamification.tb_elemental_help_log (
    id_help UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    fk_id_sender UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_receiver UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_comunidade UUID REFERENCES community.tb_comunidade(id_comunidade) ON DELETE SET NULL,
    fk_id_variant INT REFERENCES gamification.tb_elemental_variant(id_elemental_variant) ON DELETE SET NULL,
    fk_id_season INT REFERENCES gamification.tb_elemental_season(id_season) ON DELETE SET NULL,
    action VARCHAR(20) NOT NULL CHECK (action IN ('request', 'thank')),
    origin VARCHAR(30) NOT NULL DEFAULT 'telegram',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_elemental_help_receiver ON gamification.tb_elemental_help_log (fk_id_receiver, created_at);
CREATE INDEX idx_elemental_help_guardians ON gamification.tb_elemental_help_log (fk_id_comunidade, fk_id_sender) WHERE action = 'thank';

-- Seleção em andamento do /agradecer.
CREATE TABLE gamification.tb_fortme_thanks_session (
    fk_requester UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_helper UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_comunidade UUID NOT NULL REFERENCES community.tb_comunidade(id_comunidade) ON DELETE CASCADE,
    telegram_user_id BIGINT NOT NULL,
    selected_variant_ids INT[] NOT NULL DEFAULT ARRAY[]::INT[],
    expires_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_requester, fk_id_comunidade),
    CONSTRAINT chk_fortme_thanks_not_self CHECK (fk_requester <> fk_helper)
);

-- ------------------------------------------------------------------------------
-- Elementário: notícias e calendário, editados no painel
-- ------------------------------------------------------------------------------
CREATE TABLE gamification.tb_elemental_news (
    id_news UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    slug VARCHAR(80) UNIQUE NOT NULL,
    title VARCHAR(150) NOT NULL,
    summary VARCHAR(300) NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    category VARCHAR(20) NOT NULL CHECK (category IN ('fortnite', 'elementario', 'temporada', 'atualizacao', 'evento')),
    image_url TEXT,
    is_featured BOOLEAN NOT NULL DEFAULT FALSE,
    is_published BOOLEAN NOT NULL DEFAULT FALSE,
    published_at TIMESTAMPTZ,               -- Data exibida; no futuro, a notícia fica agendada
    view_count INT NOT NULL DEFAULT 0,
    fk_id_created_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_elemental_news_date CHECK (NOT is_published OR published_at IS NOT NULL)
);

CREATE INDEX idx_elemental_news_published ON gamification.tb_elemental_news (published_at DESC) WHERE is_published;

CREATE TABLE gamification.tb_elemental_event (
    id_event UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    title VARCHAR(100) NOT NULL,
    description VARCHAR(500) NOT NULL DEFAULT '',
    kind VARCHAR(20) NOT NULL CHECK (kind IN ('retorno', 'lancamento', 'temporada', 'evento')),
    starts_on DATE NOT NULL,
    ends_on DATE,
    mystery_count SMALLINT NOT NULL DEFAULT 0 CHECK (mystery_count BETWEEN 0 AND 20), -- Elementais ainda não revelados
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_elemental_event_period CHECK (ends_on >= starts_on)
);

CREATE INDEX idx_elemental_event_period ON gamification.tb_elemental_event (starts_on);

CREATE TABLE gamification.tb_elemental_event_sprite (
    fk_id_event UUID NOT NULL REFERENCES gamification.tb_elemental_event(id_event) ON DELETE CASCADE,
    fk_id_sprite INT NOT NULL REFERENCES gamification.tb_elemental_sprite(id_elemental_sprite) ON DELETE CASCADE,
    PRIMARY KEY (fk_id_event, fk_id_sprite)
);

-- ------------------------------------------------------------------------------
-- Skins do dia
-- ------------------------------------------------------------------------------
CREATE TABLE gamification.tb_fortme_feature (
    id_feature UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    code VARCHAR(30) UNIQUE NOT NULL,
    name VARCHAR(100) NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    display_order INT NOT NULL DEFAULT 0
);

CREATE TABLE gamification.tb_fortme_content (
    id_content UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    fk_id_feature UUID NOT NULL REFERENCES gamification.tb_fortme_feature(id_feature) ON DELETE RESTRICT,
    fk_created_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    name VARCHAR(255) NOT NULL,
    text TEXT NOT NULL DEFAULT '',
    tag VARCHAR(20) CHECK (tag IN ('tryhard', 'tryhard_100', 'banana', 'banana_100')), -- Só no TryhardMe
    media_type VARCHAR(20) NOT NULL DEFAULT 'photo' CHECK (media_type IN ('photo', 'video', 'animation')),
    telegram_file_id TEXT,
    source_url TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'deleted')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_fortme_content_feature ON gamification.tb_fortme_content (fk_id_feature, status);

CREATE TABLE gamification.tb_fortme_daily_usage (
    id_usage UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    fk_id_feature UUID NOT NULL REFERENCES gamification.tb_fortme_feature(id_feature) ON DELETE RESTRICT,
    fk_id_content UUID REFERENCES gamification.tb_fortme_content(id_content) ON DELETE SET NULL,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_comunidade UUID REFERENCES community.tb_comunidade(id_comunidade) ON DELETE CASCADE,
    bot_id VARCHAR(50) NOT NULL REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    telegram_chat_id BIGINT,
    telegram_message_id BIGINT,
    tryhard_percentage SMALLINT CHECK (tryhard_percentage BETWEEN 0 AND 100),
    usage_date DATE NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX uk_fortme_daily_usage_scope ON gamification.tb_fortme_daily_usage
    (fk_id_feature, fk_id_user, usage_date, COALESCE(fk_id_comunidade, '00000000-0000-0000-0000-000000000000'));
CREATE INDEX idx_fortme_daily_usage_ranking ON gamification.tb_fortme_daily_usage (fk_id_feature, fk_id_comunidade, usage_date);

CREATE TABLE gamification.tb_fortme_vote (
    fk_daily_usage UUID NOT NULL REFERENCES gamification.tb_fortme_daily_usage(id_usage) ON DELETE CASCADE,
    fk_voter UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    vote VARCHAR(10) NOT NULL CHECK (vote IN ('heart', 'hat')),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_daily_usage, fk_voter)
);

-- ------------------------------------------------------------------------------
-- Fila de imagens
-- ------------------------------------------------------------------------------
-- queued -> processing -> ready -> delivered
--                    \-> queued (nova tentativa)   \-> failed
-- O image-worker reserva jobs com FOR UPDATE SKIP LOCKED e uma reserva com prazo.
CREATE TABLE gamification.tb_fortme_async_job (
    id_job UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    correlation_id UUID UNIQUE,
    bot_id VARCHAR(50) NOT NULL REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    command VARCHAR(50) NOT NULL,
    kind VARCHAR(20) NOT NULL DEFAULT 'card' CHECK (kind IN ('card', 'mosaic')),
    fk_id_comunidade UUID REFERENCES community.tb_comunidade(id_comunidade) ON DELETE SET NULL,
    fk_id_user UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    telegram_chat_id BIGINT NOT NULL,
    telegram_user_id BIGINT NOT NULL,
    telegram_command_message_id BIGINT,
    telegram_temporary_message_id BIGINT,
    status VARCHAR(20) NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'processing', 'ready', 'delivered', 'failed')),
    fk_id_template_version UUID REFERENCES bot_engine.tb_render_template_version(id_version) ON DELETE SET NULL,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb, -- Dados já resolvidos: o worker não consulta o domínio
    cache_key CHAR(64),
    caption TEXT,
    buttons JSONB NOT NULL DEFAULT '[]'::jsonb,
    is_ephemeral BOOLEAN NOT NULL DEFAULT FALSE,    -- No grupo, só quem pediu vê a imagem
    discard_message BOOLEAN NOT NULL DEFAULT FALSE, -- /buildcards: a mensagem é apagada e fica só o file_id
    priority SMALLINT NOT NULL DEFAULT 0,           -- Lotes usam valores negativos para não atrasar pedidos
    telegram_file_id TEXT,
    telegram_message_id BIGINT,
    attempt_count INT NOT NULL DEFAULT 0,
    max_attempts INT NOT NULL DEFAULT 3,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    lease_expires_at TIMESTAMPTZ,
    error_message TEXT,
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_fortme_async_job_claim ON gamification.tb_fortme_async_job (priority DESC, next_attempt_at)
    WHERE status IN ('queued', 'processing', 'ready');

-- file_id já enviado ao Telegram. A chave resume template, dados e versão do renderizador,
-- então qualquer mudança gera outra chave e nada precisa ser invalidado.
CREATE TABLE gamification.tb_render_cache (
    bot_id VARCHAR(50) NOT NULL REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    cache_key CHAR(64) NOT NULL,
    telegram_file_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (bot_id, cache_key)
);

-- ------------------------------------------------------------------------------
-- Dados iniciais
-- ------------------------------------------------------------------------------
INSERT INTO gamification.tb_fortme_feature (code, name, display_order) VALUES
    ('fortme', 'FortMe', 1), ('fortgirl', 'FortGirl', 2), ('jonesyme', 'JonesyMe', 3), ('tryhardme', 'TryhardMe', 4);

INSERT INTO gamification.tb_elemental_category (code, name, card_color, panel_color, border_color, progress_color, display_order) VALUES
    ('basico',  'Básico',  '#1E90FF', '#5B6C8E', '#CBD2DE', '#1E90FF', 1),
    ('dourado', 'Dourado', '#FFD700', '#4A3B10', '#FFD700', '#FFB300', 2),
    ('hacker',  'Hacker',  '#8A2BE2', '#444EBC', '#A2AEF0', '#8A2BE2', 3),
    ('cacador', 'Caçador', '#821D9A', '#821D9A', '#D77CE1', '#D77CE1', 4);
