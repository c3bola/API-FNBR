-- ==============================================================================
-- FORTNITE BRASIL - SCHEMA: COMMUNITY
-- Comunidades, membros, moderação, parceiros e atendimento.
-- Dependência: iam. As chaves estrangeiras para bot_engine.tb_bot são criadas no
-- fim de bot_engine.sql, porque bot_engine depende deste schema.
-- ==============================================================================
DROP SCHEMA IF EXISTS community CASCADE;
CREATE SCHEMA community;

-- ------------------------------------------------------------------------------
-- Comunidades e membros
-- ------------------------------------------------------------------------------
CREATE TABLE community.tb_mode (
    id_mode SERIAL PRIMARY KEY,
    name VARCHAR(50) UNIQUE NOT NULL,       -- Modo de jogo ou assunto (Ex: 'Lego')
    description VARCHAR(255),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE community.tb_comunidade (
    id_comunidade UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    name VARCHAR(255) NOT NULL,
    platform VARCHAR(50) NOT NULL CHECK (platform IN ('telegram', 'discord', 'web')),
    platform_id VARCHAR(100) NOT NULL,      -- Chat ID na plataforma
    username VARCHAR(100),                  -- @ público do chat, sem arroba
    invite_link TEXT,
    type VARCHAR(50) NOT NULL CHECK (type IN ('community', 'group', 'supergroup', 'channel')),
    visibility VARCHAR(20) NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private', 'restricted')),
    is_forum BOOLEAN NOT NULL DEFAULT FALSE,
    fk_id_mode INT NOT NULL REFERENCES community.tb_mode(id_mode) ON DELETE RESTRICT,
    description TEXT,
    cover_image_url VARCHAR(255),
    icon_name VARCHAR(50) DEFAULT 'Users',
    theme_color VARCHAR(20) DEFAULT '#9333ea',
    badge_text VARCHAR(50),
    badge_color VARCHAR(50),
    is_vip BOOLEAN NOT NULL DEFAULT FALSE,  -- Grupo do Clubinho: exige assinatura para os sorteios
    is_official BOOLEAN NOT NULL DEFAULT FALSE,
    language VARCHAR(20) DEFAULT 'pt-BR',
    member_count INT,                       -- Total informado pela plataforma; NULL enquanto desconhecido
    status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'kicked')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_comunidade_platform UNIQUE (platform, platform_id)
);

CREATE INDEX idx_comunidade_mode ON community.tb_comunidade (fk_id_mode);
CREATE INDEX idx_comunidade_status_type ON community.tb_comunidade (status, type);

CREATE TABLE community.tb_comunidade_vinculo (
    fk_id_grupo UUID PRIMARY KEY REFERENCES community.tb_comunidade(id_comunidade) ON DELETE CASCADE,
    fk_id_canal UUID NOT NULL UNIQUE REFERENCES community.tb_comunidade(id_comunidade) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_grupo_canal_diferentes CHECK (fk_id_grupo <> fk_id_canal)
);

CREATE TABLE community.tb_comunidade_member (
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_comunidade UUID NOT NULL REFERENCES community.tb_comunidade(id_comunidade) ON DELETE CASCADE,
    registered_by_bot VARCHAR(50),
    registration_action VARCHAR(50),        -- Ex: 'join', 'command'
    custom_tag VARCHAR(16),                 -- Título exibido no Telegram
    rules_accepted_at TIMESTAMPTZ,
    status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'left', 'kicked')),
    last_interaction_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_user, fk_id_comunidade)
);

CREATE INDEX idx_member_comunidade ON community.tb_comunidade_member (fk_id_comunidade, status);

CREATE TABLE community.tb_member_note (
    id_note SERIAL PRIMARY KEY,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_author UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    text TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_member_note_user ON community.tb_member_note (fk_id_user, created_at DESC);

-- ------------------------------------------------------------------------------
-- Moderação
-- ------------------------------------------------------------------------------
-- Uma linha por punição. Revogar (unban, unmute) encerra a linha, nunca a apaga:
-- a linha do tempo do membro depende desse histórico.
CREATE TABLE community.tb_moderation_action (
    id_action UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    fk_id_comunidade UUID REFERENCES community.tb_comunidade(id_comunidade) ON DELETE CASCADE, -- NULL = todas
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_moderator UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    fk_id_bot VARCHAR(50),
    type VARCHAR(20) NOT NULL CHECK (type IN ('ban', 'mute', 'warn')),
    source VARCHAR(40) NOT NULL DEFAULT 'manual' CHECK (source IN (
        'manual', 'panel', 'auto-warn', 'auto-ban-blacklist', 'auto-detection', 'auto-ban-elsewhere', 'rules')),
    reason TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'expired')),
    expires_at TIMESTAMPTZ,
    log_chat_id BIGINT,                     -- Mensagem de log, usada por /editban
    log_message_id BIGINT,
    revoked_at TIMESTAMPTZ,
    fk_id_revoked_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_moderation_user ON community.tb_moderation_action (fk_id_user, created_at DESC);
CREATE INDEX idx_moderation_expiry ON community.tb_moderation_action (expires_at) WHERE status = 'active' AND expires_at IS NOT NULL;
CREATE UNIQUE INDEX uk_moderation_active ON community.tb_moderation_action (fk_id_comunidade, fk_id_user, type)
    NULLS NOT DISTINCT WHERE status = 'active' AND type IN ('ban', 'mute');

CREATE TABLE community.tb_blacklist_item (
    id_item SERIAL PRIMARY KEY,
    fk_id_comunidade UUID REFERENCES community.tb_comunidade(id_comunidade) ON DELETE CASCADE, -- NULL = todas
    kind VARCHAR(10) NOT NULL DEFAULT 'url' CHECK (kind IN ('url', 'word')),
    pattern VARCHAR(500) NOT NULL,          -- Normalizado em minúsculas
    reason TEXT,
    fk_id_created_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_blacklist_pattern UNIQUE NULLS NOT DISTINCT (fk_id_comunidade, pattern)
);

-- Respostas prontas disparadas por #palavra.
CREATE TABLE community.tb_message_extra (
    id_extra SERIAL PRIMARY KEY,
    fk_id_comunidade UUID REFERENCES community.tb_comunidade(id_comunidade) ON DELETE CASCADE, -- NULL = todas
    keyword VARCHAR(50) NOT NULL,
    text TEXT,
    media_type VARCHAR(20) CHECK (media_type IN ('photo', 'video', 'animation', 'sticker', 'document', 'audio', 'voice')),
    telegram_file_id TEXT,
    buttons JSONB NOT NULL DEFAULT '[]'::jsonb,
    fk_id_created_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_extra_keyword UNIQUE NULLS NOT DISTINCT (fk_id_comunidade, keyword),
    CONSTRAINT chk_extra_content CHECK (text IS NOT NULL OR telegram_file_id IS NOT NULL),
    CONSTRAINT chk_extra_media CHECK ((media_type IS NULL) = (telegram_file_id IS NULL))
);

-- Mensagens que o bot apaga mais tarde (GIFs com prazo, avisos, boas-vindas).
CREATE TABLE community.tb_message_cleanup (
    id_cleanup BIGSERIAL PRIMARY KEY,
    fk_id_bot VARCHAR(50) NOT NULL,
    chat_id BIGINT NOT NULL,
    message_id BIGINT NOT NULL,
    telegram_user_id BIGINT,
    kind VARCHAR(20) NOT NULL DEFAULT 'gif' CHECK (kind IN ('gif', 'notice')),
    delete_at TIMESTAMPTZ NOT NULL,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_message_cleanup UNIQUE (fk_id_bot, chat_id, message_id)
);

CREATE INDEX idx_message_cleanup_due ON community.tb_message_cleanup (delete_at) WHERE deleted_at IS NULL;

-- ------------------------------------------------------------------------------
-- Parceiros
-- ------------------------------------------------------------------------------
CREATE TABLE community.tb_partner (
    id_partner SERIAL PRIMARY KEY,
    fk_id_user UUID NOT NULL UNIQUE REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    description TEXT,
    invite_link TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE community.tb_partner_post (
    id_post BIGSERIAL PRIMARY KEY,
    fk_id_partner INT NOT NULL REFERENCES community.tb_partner(id_partner) ON DELETE CASCADE,
    fk_id_comunidade UUID NOT NULL REFERENCES community.tb_comunidade(id_comunidade) ON DELETE CASCADE,
    telegram_message_id BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_partner_post UNIQUE (fk_id_comunidade, telegram_message_id)
);

CREATE INDEX idx_partner_post_partner ON community.tb_partner_post (fk_id_partner, created_at DESC);

-- ------------------------------------------------------------------------------
-- Atendimento
-- ------------------------------------------------------------------------------
CREATE TABLE community.tb_ticket_type (
    code VARCHAR(20) PRIMARY KEY,
    name VARCHAR(50) NOT NULL,
    sort_order INT NOT NULL DEFAULT 0
);

CREATE TABLE community.tb_ticket (
    id_ticket VARCHAR(8) PRIMARY KEY DEFAULT SUBSTRING(REPLACE(public.uuid_generate_v4()::text, '-', '') FROM 1 FOR 8),
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_type VARCHAR(20) NOT NULL REFERENCES community.tb_ticket_type(code) ON DELETE RESTRICT,
    fk_id_attendant UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'closed')),
    service_chat_id BIGINT,                 -- Onde a equipe foi avisada
    service_thread_id BIGINT,
    service_message_id BIGINT,
    invite_link TEXT,
    closed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX uk_ticket_open_user ON community.tb_ticket (fk_id_user) WHERE status <> 'closed';
CREATE INDEX idx_ticket_status ON community.tb_ticket (status, created_at DESC);

CREATE TABLE community.tb_ticket_message (
    id_message BIGSERIAL PRIMARY KEY,
    fk_id_ticket VARCHAR(8) NOT NULL REFERENCES community.tb_ticket(id_ticket) ON DELETE CASCADE,
    fk_id_author UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    from_staff BOOLEAN NOT NULL,
    text TEXT,
    service_message_id BIGINT,              -- Cópia no grupo de atendimento; a resposta a ela volta ao usuário
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_ticket_message_ticket ON community.tb_ticket_message (fk_id_ticket, created_at);

-- ------------------------------------------------------------------------------
-- Dados iniciais. 'Geral' é o modo padrão de novas comunidades.
-- ------------------------------------------------------------------------------
INSERT INTO community.tb_mode (name) VALUES
    ('Geral'), ('Logs'), ('Atendimento'), ('Lego'), ('Salve o mundo'),
    ('Girls'), ('Principal'), ('Notícias'), ('Wallpapers'),
    ('Ballistic'), ('Server Brasil'), ('Competitive'),
    ('Server Europe'), ('Server Oceania');

INSERT INTO community.tb_ticket_type (code, name, sort_order) VALUES
    ('denuncia', 'Denúncia', 1), ('reclamacao', 'Reclamação', 2), ('elogio', 'Elogio', 3),
    ('sugestao', 'Sugestão', 4), ('parceria', 'Parceria', 5), ('duvida', 'Dúvida', 6),
    ('adms', 'Falar com ADMs', 7);
