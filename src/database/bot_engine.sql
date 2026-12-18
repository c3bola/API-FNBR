-- ==============================================================================
-- FORTNITE BRASIL - SCHEMA: BOT_ENGINE
-- Bots, módulos, comandos, configuração por grupo, comunicados e templates de imagem.
-- Dependências: iam, community.
-- ==============================================================================
DROP SCHEMA IF EXISTS bot_engine CASCADE;
CREATE SCHEMA bot_engine;

-- ------------------------------------------------------------------------------
-- Bots, módulos e comandos
-- ------------------------------------------------------------------------------
CREATE TABLE bot_engine.tb_bot (
    id_bot VARCHAR(50) PRIMARY KEY,         -- Slug (Ex: 'fortme')
    bot_token TEXT NOT NULL UNIQUE,         -- Segredo: nunca sai pela API
    name VARCHAR(100) NOT NULL,
    username VARCHAR(100) NOT NULL,
    category VARCHAR(100) NOT NULL,         -- Define a estratégia carregada pelo bot_gateway
    theme_color VARCHAR(50) DEFAULT 'purple',
    status VARCHAR(20) NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'offline', 'maintenance')),
    route VARCHAR(150) NOT NULL,
    icon VARCHAR(50) NOT NULL DEFAULT 'Bot',
    sort_order INT NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    config_data JSONB NOT NULL DEFAULT '{}'::jsonb, -- Ajustes globais do bot (Ex: canal de regras)
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Administradores dentro do bot. fk_id_comunidade NULL = todas as comunidades.
CREATE TABLE bot_engine.tb_bot_admin (
    id_bot_admin SERIAL PRIMARY KEY,
    fk_id_bot VARCHAR(50) NOT NULL REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    fk_id_comunidade UUID REFERENCES community.tb_comunidade(id_comunidade) ON DELETE CASCADE,
    role VARCHAR(20) NOT NULL DEFAULT 'admin' CHECK (role IN ('owner', 'admin', 'moderator')),
    fk_id_added_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_bot_admin UNIQUE NULLS NOT DISTINCT (fk_id_bot, fk_id_user, fk_id_comunidade)
);

-- Tópico (ou chat) que recebe cada tipo de mensagem do bot: logs, atendimento etc.
CREATE TABLE bot_engine.tb_bot_channel (
    fk_id_bot VARCHAR(50) NOT NULL REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    purpose VARCHAR(50) NOT NULL,           -- Ex: 'log:ban', 'ticket:denuncia', 'rules'
    chat_id BIGINT NOT NULL,
    thread_id BIGINT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_bot, purpose)
);

CREATE TABLE bot_engine.tb_module (
    id_module SERIAL PRIMARY KEY,
    fk_id_bot VARCHAR(50) NOT NULL REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    code VARCHAR(50) NOT NULL,
    name VARCHAR(100) NOT NULL,
    description TEXT,
    icon VARCHAR(50) NOT NULL DEFAULT 'Box',
    status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'testing', 'inactive')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_module_bot_code UNIQUE (fk_id_bot, code)
);

CREATE TABLE bot_engine.tb_command (
    id_command SERIAL PRIMARY KEY,
    fk_id_module INT NOT NULL REFERENCES bot_engine.tb_module(id_module) ON DELETE CASCADE,
    command_trigger VARCHAR(50) NOT NULL CHECK (command_trigger LIKE '/%'),
    aliases TEXT[] NOT NULL DEFAULT '{}',
    description VARCHAR(255) NOT NULL,
    category_name VARCHAR(50),
    icon VARCHAR(50) DEFAULT 'Terminal',
    response_config JSONB NOT NULL DEFAULT '{}'::jsonb, -- Aba "Resposta" do painel
    custom_config JSONB NOT NULL DEFAULT '{}'::jsonb,   -- Aba "Configurações" do painel
    access_level VARCHAR(30) NOT NULL DEFAULT 'community' CHECK (access_level IN ('community', 'club', 'admin')),
    requires_worker BOOLEAN NOT NULL DEFAULT FALSE,     -- Gera imagem no image-worker
    is_custom BOOLEAN NOT NULL DEFAULT FALSE,           -- Criado no painel: responde com response_config em vez de código
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_command_trigger_module UNIQUE (fk_id_module, command_trigger)
);

-- Sem linhas, o comando vale em todos os grupos do bot; com linhas, só nos listados.
CREATE TABLE bot_engine.tb_command_authorized_group (
    fk_id_command INT NOT NULL REFERENCES bot_engine.tb_command(id_command) ON DELETE CASCADE,
    fk_id_comunidade UUID NOT NULL REFERENCES community.tb_comunidade(id_comunidade) ON DELETE CASCADE,
    assigned_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_command, fk_id_comunidade)
);

-- Origem de todas as métricas de uso do painel.
CREATE TABLE bot_engine.tb_command_usage (
    fk_id_command INT NOT NULL REFERENCES bot_engine.tb_command(id_command) ON DELETE CASCADE,
    usage_date DATE NOT NULL,
    fk_id_user UUID NOT NULL REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    executions INT NOT NULL DEFAULT 1,
    PRIMARY KEY (fk_id_command, usage_date, fk_id_user)
);

CREATE INDEX idx_command_usage_date ON bot_engine.tb_command_usage (usage_date);

CREATE TABLE bot_engine.tb_comunidade_bot_setting (
    fk_id_comunidade UUID NOT NULL REFERENCES community.tb_comunidade(id_comunidade) ON DELETE CASCADE,
    fk_id_bot VARCHAR(50) NOT NULL REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    config_data JSONB NOT NULL DEFAULT '{}'::jsonb, -- O que o administrador escolheu
    state_data JSONB NOT NULL DEFAULT '{}'::jsonb,  -- O que o bot precisa lembrar (Ex: última boas-vindas)
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_comunidade, fk_id_bot)
);

CREATE TABLE bot_engine.tb_dynamic_variable (
    id_variable SERIAL PRIMARY KEY,
    tag VARCHAR(50) UNIQUE NOT NULL,
    name VARCHAR(100) NOT NULL,
    description TEXT,
    example_preview VARCHAR(255),
    scope VARCHAR(50) NOT NULL DEFAULT 'global',
    resolver_action VARCHAR(100) NOT NULL,
    accepts_parameters BOOLEAN NOT NULL DEFAULT FALSE,
    params_schema JSONB NOT NULL DEFAULT '[]'::jsonb,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_dynamic_variable_scope ON bot_engine.tb_dynamic_variable (scope, is_active);

-- ------------------------------------------------------------------------------
-- Notificações da loja
-- ------------------------------------------------------------------------------
CREATE TABLE bot_engine.tb_notification_category (
    id_category SMALLSERIAL PRIMARY KEY,
    fk_id_bot VARCHAR(50) NOT NULL REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    code VARCHAR(50) NOT NULL,
    name VARCHAR(100) NOT NULL,
    description VARCHAR(255),
    supports_schedule BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    default_config JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_notification_category_bot_code UNIQUE (fk_id_bot, code)
);

CREATE TABLE bot_engine.tb_comunidade_notification_setting (
    fk_id_comunidade UUID NOT NULL REFERENCES community.tb_comunidade(id_comunidade) ON DELETE CASCADE,
    fk_id_category SMALLINT NOT NULL REFERENCES bot_engine.tb_notification_category(id_category) ON DELETE CASCADE,
    is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    send_time TIME,
    last_sent_at TIMESTAMPTZ,
    config_data JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_comunidade, fk_id_category)
);

CREATE INDEX idx_notification_setting_dispatch
    ON bot_engine.tb_comunidade_notification_setting (fk_id_category, send_time) WHERE is_enabled;

-- ------------------------------------------------------------------------------
-- Comunicados (painel) e /broadcast (bots)
-- ------------------------------------------------------------------------------
CREATE TABLE bot_engine.tb_announcement (
    id_announcement UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    fk_id_bot VARCHAR(50) NOT NULL REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    fk_id_author UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    title VARCHAR(150) NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    source_chat_id BIGINT,                  -- Preenchidos quando o envio copia uma mensagem existente
    source_message_id BIGINT,
    status VARCHAR(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'sending', 'sent')),
    scheduled_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_announcement_source CHECK ((source_chat_id IS NULL) = (source_message_id IS NULL)),
    CONSTRAINT chk_announcement_schedule CHECK (status <> 'scheduled' OR scheduled_at IS NOT NULL)
);

CREATE INDEX idx_announcement_dispatch ON bot_engine.tb_announcement (scheduled_at) WHERE status IN ('scheduled', 'sending');

CREATE TABLE bot_engine.tb_announcement_target (
    fk_id_announcement UUID NOT NULL REFERENCES bot_engine.tb_announcement(id_announcement) ON DELETE CASCADE,
    fk_id_comunidade UUID NOT NULL REFERENCES community.tb_comunidade(id_comunidade) ON DELETE CASCADE,
    status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
    attempt_count INT NOT NULL DEFAULT 0,
    lease_expires_at TIMESTAMPTZ,
    telegram_message_id BIGINT,
    error_message TEXT,
    sent_at TIMESTAMPTZ,
    PRIMARY KEY (fk_id_announcement, fk_id_comunidade)
);

-- ------------------------------------------------------------------------------
-- Templates de imagem (Fabric.js)
-- ------------------------------------------------------------------------------
CREATE TABLE bot_engine.tb_render_asset (
    id_asset UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    sha256 CHAR(64) NOT NULL UNIQUE,
    mime_type VARCHAR(50) NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp')),
    file_name VARCHAR(255) NOT NULL,
    size_bytes INT NOT NULL CHECK (size_bytes > 0),
    width INT NOT NULL CHECK (width > 0),
    height INT NOT NULL CHECK (height > 0),
    storage_path TEXT NOT NULL,             -- Relativo à pasta de uploads
    fk_id_created_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE bot_engine.tb_render_template (
    id_template UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    fk_id_bot VARCHAR(50) NOT NULL REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE,
    code VARCHAR(50) NOT NULL,              -- Ex: 'elemental_card'
    name VARCHAR(100) NOT NULL,
    fk_id_published_version UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_render_template_code UNIQUE (fk_id_bot, code)
);

-- Versões são imutáveis: salvar no editor sempre cria outra linha.
CREATE TABLE bot_engine.tb_render_template_version (
    id_version UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    fk_id_template UUID NOT NULL REFERENCES bot_engine.tb_render_template(id_template) ON DELETE CASCADE,
    version INT NOT NULL CHECK (version > 0),
    width INT NOT NULL CHECK (width BETWEEN 1 AND 4096),
    height INT NOT NULL CHECK (height BETWEEN 1 AND 4096),
    fabric_version VARCHAR(20) NOT NULL,
    canvas_json JSONB NOT NULL,
    fk_id_created_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uk_render_template_version UNIQUE (fk_id_template, version),
    CONSTRAINT uk_render_version_template UNIQUE (id_version, fk_id_template)
);

-- A versão publicada tem de pertencer ao próprio template.
ALTER TABLE bot_engine.tb_render_template
    ADD CONSTRAINT fk_render_template_published
    FOREIGN KEY (fk_id_published_version, id_template)
    REFERENCES bot_engine.tb_render_template_version (id_version, fk_id_template);

-- ------------------------------------------------------------------------------
-- Chaves estrangeiras de community que dependem de tb_bot
-- ------------------------------------------------------------------------------
ALTER TABLE community.tb_comunidade_member
    ADD CONSTRAINT fk_member_registered_by_bot FOREIGN KEY (registered_by_bot)
    REFERENCES bot_engine.tb_bot(id_bot) ON DELETE SET NULL;
ALTER TABLE community.tb_moderation_action
    ADD CONSTRAINT fk_moderation_bot FOREIGN KEY (fk_id_bot)
    REFERENCES bot_engine.tb_bot(id_bot) ON DELETE SET NULL;
ALTER TABLE community.tb_message_cleanup
    ADD CONSTRAINT fk_cleanup_bot FOREIGN KEY (fk_id_bot)
    REFERENCES bot_engine.tb_bot(id_bot) ON DELETE CASCADE;

-- ------------------------------------------------------------------------------
-- Dados iniciais. Os tokens são marcadores: troque-os pelos reais em cada ambiente.
-- ------------------------------------------------------------------------------
INSERT INTO bot_engine.tb_bot (id_bot, bot_token, name, username, category, theme_color, status, route, icon, sort_order) VALUES
('fortme',       'TOKEN_FORTME',       'FortMeBot',       '@FortMeBot',       'Engajamento',         'purple', 'online',  '/bots/fortme',       'Bot',          1),
('guardaoi',     'TOKEN_GUARDAOI',     'GuardaOiBot',     '@GuardaOiBot',     'Moderação',           'blue',   'online',  '/bots/guardaoi',     'Shield',       2),
('sorteio',      'TOKEN_SORTEIO',      'SorteioFnbrBot',  '@SorteioFnbrBot',  'Sorteios',            'orange', 'online',  '/bots/sorteio',      'Gift',         3),
('battlebus',    'TOKEN_BATTLEBUS',    'BattleBusBot',    '@BattleBusBot',    'Registro de Players', 'cyan',   'online',  '/bots/battlebus',    'Bus',          4),
('lojafortnite', 'TOKEN_LOJA',         'LojaFortniteBot', '@LojaFortniteBot', 'Loja e Alertas',      'yellow', 'online',  '/bots/lojafortnite', 'ShoppingCart', 5),
('fortcards',    'TOKEN_FORTCARDS',    'FortCardsBot',    '@FortCardsBot',    'Coleção de Cards',    'purple', 'online',  '/bots/fortcards',    'Layers',       6),
('ioguard',      'TOKEN_IOGUARD',      'IO Guard Bot',    '@ioguardbot',      'Testes',              'green',  'online',  '/bots/ioguard',      'ShieldAlert',  7);

-- Fora do escopo atual: não aparecem no painel nem são atendidos pelo gateway.
UPDATE bot_engine.tb_bot SET is_active = FALSE, status = 'offline' WHERE id_bot IN ('battlebus', 'lojafortnite', 'fortcards', 'ioguard');

INSERT INTO bot_engine.tb_module (fk_id_bot, code, name, description, icon) VALUES
('fortme',   'elementais',   'Coleção Elemental',  'Coleção de elementais, cards individuais e mosaicos', 'Layers'),
('fortme',   'skins',        'Skins do Dia',       'FortMe, FortGirl, JonesyMe e TryhardMe',              'Shirt'),
('fortme',   'x1',           'X1',                 'Duelos entre membros',                                'Swords'),
('fortme',   'geral',        'Geral',              'Ajuda, rankings e administração do bot',              'Settings'),
('guardaoi', 'moderacao',    'Moderação',          'Banimentos, silenciamentos, avisos e lista negra',    'Shield'),
('guardaoi', 'modo_noturno', 'Modo Noturno',       'Fecha e abre os grupos no horário configurado',       'Moon'),
('guardaoi', 'atendimento',  'Atendimento',        'Tickets entre membros e equipe',                      'Headphones'),
('guardaoi', 'parceiros',    'Parceiros',          'Cadastro e divulgações dos parceiros',                'Handshake'),
('guardaoi', 'geral',        'Geral',              'Regras, extras, tags, grupos e administradores',      'Settings'),
('sorteio',  'sorteios',     'Sorteios',           'Criação, participação e apuração de sorteios',        'Gift'),
('sorteio',  'clubinho',     'Clubinho',           'Assinaturas, pagamentos e caixa',                     'Star'),
('sorteio',  'geral',        'Geral',              'Ajuda, administradores e logs',                       'Settings');

INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, requires_worker)
SELECT m.id_module, v.trigger, v.aliases::text[], v.description, v.access, v.worker
FROM (VALUES
-- FortMe
('fortme', 'elementais', '/elementais', '{/sprites}', 'Painel da coleção de elementais', 'community', FALSE),
('fortme', 'elementais', '/sprite', '{}', 'Consulta um elemental pelo nome', 'community', TRUE),
('fortme', 'elementais', '/colecao', '{}', 'Imagem com a sua coleção', 'community', TRUE),
('fortme', 'elementais', '/faltam', '{}', 'Imagem com os elementais que faltam', 'community', TRUE),
('fortme', 'elementais', '/estatisticas', '{}', 'Progresso por categoria', 'community', FALSE),
('fortme', 'elementais', '/perfil', '{}', 'Perfil de colecionador', 'community', FALSE),
('fortme', 'elementais', '/configsprites', '{}', 'Preferências de ajuda, DM e menções', 'community', FALSE),
('fortme', 'elementais', '/guardioes', '{}', 'Quem mais ajudou no grupo', 'community', FALSE),
('fortme', 'elementais', '/diario', '{}', 'Últimas marcações do grupo', 'community', FALSE),
('fortme', 'elementais', '/agradecer', '{}', 'Registra quem ajudou você', 'community', FALSE),
('fortme', 'elementais', '/ajuda', '{}', 'Pede ajuda com um elemental', 'community', FALSE),
('fortme', 'elementais', '/comparar', '{}', 'Compara duas coleções', 'community', FALSE),
('fortme', 'elementais', '/addcapa', '{}', 'Escolhe a capa da coleção', 'club', FALSE),
('fortme', 'elementais', '/jardim', '{/garden}', 'Jardim com os elementais dominados', 'community', TRUE),
('fortme', 'elementais', '/addcapaglobal', '{}', 'Cadastra uma capa para todos', 'admin', FALSE),
('fortme', 'elementais', '/addtemporada', '{}', 'Cadastra e ativa uma temporada', 'admin', FALSE),
('fortme', 'elementais', '/settemporada', '{}', 'Ativa uma temporada cadastrada', 'admin', FALSE),
('fortme', 'elementais', '/addelemental', '{/setelemental}', 'Cadastra ou altera um elemental', 'admin', FALSE),
('fortme', 'elementais', '/configelemental', '{}', 'Disponibilidade dos elementais por temporada', 'admin', FALSE),
('fortme', 'elementais', '/buildcards', '{}', 'Refaz as imagens dos cards', 'admin', TRUE),
('fortme', 'elementais', '/configmosaico', '{/uimosaico,/setui}', 'Aparência dos mosaicos', 'admin', FALSE),
('fortme', 'skins', '/fortme', '{}', 'Sua skin do dia', 'community', FALSE),
('fortme', 'skins', '/fortgirl', '{}', 'Sua FortGirl do dia', 'community', FALSE),
('fortme', 'skins', '/jonesyme', '{}', 'Seu Jonesy do dia', 'community', FALSE),
('fortme', 'skins', '/tryhardme', '{}', 'Seu nível de tryhard do dia', 'community', FALSE),
('fortme', 'skins', '/registertryhardimage', '{}', 'Cadastra mídia do TryhardMe', 'admin', FALSE),
('fortme', 'x1', '/x1', '{}', 'Desafia alguém para um duelo', 'community', FALSE),
('fortme', 'x1', '/x1stats', '{}', 'Estatísticas dos duelos de hoje', 'community', FALSE),
('fortme', 'geral', '/help', '{/start}', 'Lista de comandos', 'community', FALSE),
('fortme', 'geral', '/ranking', '{}', 'Rankings do grupo', 'community', FALSE),
('fortme', 'geral', '/sendrank', '{}', 'Envia um ranking para todos os grupos', 'admin', FALSE),
('fortme', 'geral', '/broadcast', '{}', 'Envia uma mensagem para todos os grupos', 'admin', FALSE),
('fortme', 'geral', '/config', '{}', 'Liga e desliga comandos', 'admin', FALSE),
('fortme', 'geral', '/addadmin', '{}', 'Adiciona um administrador do bot', 'admin', FALSE),
('fortme', 'geral', '/rmadmin', '{}', 'Remove um administrador do bot', 'admin', FALSE),
-- GuardaOi
('guardaoi', 'moderacao', '/ban', '{}', 'Bane um membro', 'admin', FALSE),
('guardaoi', 'moderacao', '/unban', '{}', 'Remove um banimento', 'admin', FALSE),
('guardaoi', 'moderacao', '/mute', '{}', 'Silencia um membro', 'admin', FALSE),
('guardaoi', 'moderacao', '/unmute', '{}', 'Remove o silenciamento', 'admin', FALSE),
('guardaoi', 'moderacao', '/warn', '{}', 'Adverte um membro', 'admin', FALSE),
('guardaoi', 'moderacao', '/editban', '{}', 'Corrige o motivo de um banimento', 'admin', FALSE),
('guardaoi', 'moderacao', '/blacklist', '{}', 'Inclui um link na lista negra', 'admin', FALSE),
('guardaoi', 'moderacao', '/rmblacklist', '{}', 'Remove um link da lista negra', 'admin', FALSE),
('guardaoi', 'modo_noturno', '/open', '{}', 'Abre o grupo', 'admin', FALSE),
('guardaoi', 'modo_noturno', '/close', '{}', 'Fecha o grupo', 'admin', FALSE),
('guardaoi', 'modo_noturno', '/agendarnoturno', '{/setnightmode}', 'Define o horário do modo noturno', 'admin', FALSE),
('guardaoi', 'modo_noturno', '/listagendamentos', '{}', 'Lista os horários por grupo', 'admin', FALSE),
('guardaoi', 'modo_noturno', '/nightmodeon', '{}', 'Liga o modo noturno', 'admin', FALSE),
('guardaoi', 'modo_noturno', '/nightmodeoff', '{}', 'Desliga o modo noturno', 'admin', FALSE),
('guardaoi', 'modo_noturno', '/nightmodestatus', '{/nightmodetime}', 'Situação do modo noturno', 'admin', FALSE),
('guardaoi', 'modo_noturno', '/openmessage', '{}', 'Mensagem de abertura', 'admin', FALSE),
('guardaoi', 'modo_noturno', '/closemessage', '{}', 'Mensagem de fechamento', 'admin', FALSE),
('guardaoi', 'atendimento', '/atendimento', '{}', 'Abre um atendimento com a equipe', 'community', FALSE),
('guardaoi', 'atendimento', '/fecharticket', '{}', 'Encerra um atendimento', 'admin', FALSE),
('guardaoi', 'atendimento', '/rgatendimento', '{}', 'Define o tópico de um tipo de atendimento', 'admin', FALSE),
('guardaoi', 'atendimento', '/link', '{}', 'Envia o link do grupo de atendimento', 'admin', FALSE),
('guardaoi', 'parceiros', '/addpartner', '{}', 'Cadastra um parceiro', 'admin', FALSE),
('guardaoi', 'parceiros', '/rmpartner', '{}', 'Remove um parceiro', 'admin', FALSE),
('guardaoi', 'parceiros', '/listpartners', '{}', 'Lista os parceiros', 'admin', FALSE),
('guardaoi', 'parceiros', '/partnerposts', '{}', 'Divulgações recentes dos parceiros', 'admin', FALSE),
('guardaoi', 'parceiros', '/parceiro', '{}', 'Como se tornar parceiro', 'community', FALSE),
('guardaoi', 'geral', '/help', '{/start,/commands}', 'Lista de comandos', 'community', FALSE),
('guardaoi', 'geral', '/myid', '{}', 'Mostra o seu ID', 'community', FALSE),
('guardaoi', 'geral', '/getidmsg', '{}', 'Mostra o ID de uma mensagem', 'admin', FALSE),
('guardaoi', 'geral', '/livre', '{}', 'Aceita as regras e libera a conversa', 'community', FALSE),
('guardaoi', 'geral', '/groupstatus', '{}', 'Configuração do grupo atual', 'admin', FALSE),
('guardaoi', 'geral', '/extra', '{}', 'Salva uma resposta para #palavra', 'admin', FALSE),
('guardaoi', 'geral', '/extradel', '{}', 'Apaga uma resposta', 'admin', FALSE),
('guardaoi', 'geral', '/extralist', '{}', 'Lista as respostas', 'community', FALSE),
('guardaoi', 'geral', '/tag', '{}', 'Escolhe o seu título no grupo', 'club', FALSE),
('guardaoi', 'geral', '/settag', '{}', 'Define o título de um administrador', 'admin', FALSE),
('guardaoi', 'geral', '/listclub', '{}', 'Lista os membros do Clubinho', 'admin', FALSE),
('guardaoi', 'geral', '/rmclub', '{}', 'Remove um membro do Clubinho dos grupos', 'admin', FALSE),
('guardaoi', 'geral', '/config', '{}', 'Painel de configuração', 'admin', FALSE),
('guardaoi', 'geral', '/logoi', '{}', 'Define o tópico de um tipo de log', 'admin', FALSE),
('guardaoi', 'geral', '/listtopics', '{/list_topics}', 'Lista os tópicos configurados', 'admin', FALSE),
('guardaoi', 'geral', '/registergroup', '{}', 'Registra o grupo atual', 'admin', FALSE),
('guardaoi', 'geral', '/unregistergroup', '{}', 'Remove o registro do grupo atual', 'admin', FALSE),
('guardaoi', 'geral', '/listgroups', '{}', 'Lista os grupos registrados', 'admin', FALSE),
('guardaoi', 'geral', '/addadmin', '{/newadm}', 'Adiciona um administrador do bot', 'admin', FALSE),
('guardaoi', 'geral', '/rmadmin', '{}', 'Remove um administrador do bot', 'admin', FALSE),
('guardaoi', 'geral', '/listadmins', '{}', 'Lista os administradores do bot', 'admin', FALSE),
-- Sorteio
('sorteio', 'sorteios', '/novosorteio', '{/sorteio}', 'Cria um sorteio a partir de uma foto', 'admin', FALSE),
('sorteio', 'sorteios', '/sorteios', '{}', 'Lista os sorteios por situação', 'admin', FALSE),
('sorteio', 'sorteios', '/participantes', '{}', 'Participantes de um sorteio', 'admin', FALSE),
('sorteio', 'sorteios', '/register', '{}', 'Importa um sorteio já encerrado', 'admin', FALSE),
('sorteio', 'sorteios', '/setcusto', '{}', 'Registra o custo de um sorteio', 'admin', FALSE),
('sorteio', 'sorteios', '/regulamento', '{}', 'Regulamento dos sorteios', 'community', FALSE),
('sorteio', 'clubinho', '/assinatura', '{}', 'Situação da sua assinatura', 'community', FALSE),
('sorteio', 'clubinho', '/pix', '{}', 'Dados para pagamento', 'community', FALSE),
('sorteio', 'clubinho', '/caixa', '{}', 'Caixa do Clubinho', 'club', FALSE),
('sorteio', 'clubinho', '/settag', '{/tag}', 'Escolhe o título do Clubinho', 'club', FALSE),
('sorteio', 'clubinho', '/sub', '{}', 'Registra um pagamento pelo comprovante', 'admin', FALSE),
('sorteio', 'clubinho', '/assinaturas', '{}', 'Lista as assinaturas por situação', 'admin', FALSE),
('sorteio', 'clubinho', '/suspend', '{}', 'Cancela uma assinatura', 'admin', FALSE),
('sorteio', 'clubinho', '/setbase', '{}', 'Valores usados no cálculo do caixa', 'admin', FALSE),
('sorteio', 'clubinho', '/sincronizarsub', '{}', 'Sincroniza cargos com as assinaturas', 'admin', FALSE),
('sorteio', 'clubinho', '/revogesub', '{}', 'Remove os cargos do Clubinho', 'admin', FALSE),
('sorteio', 'geral', '/help', '{/start}', 'Lista de comandos', 'community', FALSE),
('sorteio', 'geral', '/adduser', '{}', 'Cadastra um usuário', 'admin', FALSE),
('sorteio', 'geral', '/newadm', '{}', 'Adiciona um administrador do bot', 'admin', FALSE),
('sorteio', 'geral', '/admins', '{}', 'Lista os administradores do bot', 'admin', FALSE),
('sorteio', 'geral', '/log', '{}', 'Define o tópico de um tipo de log', 'admin', FALSE)
) AS v(bot, module, trigger, aliases, description, access, worker)
JOIN bot_engine.tb_module m ON m.fk_id_bot = v.bot AND m.code = v.module;

-- O IO Guard é o ambiente de testes do GuardaOi: mesmos módulos e comandos.
INSERT INTO bot_engine.tb_module (fk_id_bot, code, name, description, icon)
SELECT 'ioguard', code, name, description, icon FROM bot_engine.tb_module WHERE fk_id_bot = 'guardaoi' ORDER BY id_module;

INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, requires_worker)
SELECT target.id_module, c.command_trigger, c.aliases, c.description, c.access_level, c.requires_worker
FROM bot_engine.tb_command c
JOIN bot_engine.tb_module source ON source.id_module = c.fk_id_module AND source.fk_id_bot = 'guardaoi'
JOIN bot_engine.tb_module target ON target.fk_id_bot = 'ioguard' AND target.code = source.code
ORDER BY c.id_command;

INSERT INTO bot_engine.tb_render_template (fk_id_bot, code, name) VALUES
('fortme', 'elemental_card', 'Card individual do elemental');

-- Variáveis aceitas na resposta dos comandos criados no painel (bot_gateway/src/core/telegram/customCommands.ts).
INSERT INTO bot_engine.tb_dynamic_variable (tag, name, description, example_preview, scope, resolver_action) VALUES
('user',     'Nome com link',     'Menciona quem enviou o comando',            'Ana',             'command', 'user_mention'),
('username', 'Usuário',           '@usuário, ou o nome de quem não tem um',    '@ana',            'command', 'user_username'),
('userid',   'ID do usuário',     'ID numérico no Telegram',                   '123456789',       'command', 'user_id'),
('group',    'Nome do grupo',     'Grupo em que o comando foi enviado',        'Fortnite Brasil', 'command', 'group_name'),
('%',        'Número sorteado',   'Um número de 1 a 100',                      '42',              'command', 'random_percent');

INSERT INTO bot_engine.tb_notification_category (fk_id_bot, code, name, description, supports_schedule) VALUES
('lojafortnite', 'daily_shop',      'Daily Shop',      'Sends the daily shop to the group or channel.',          TRUE),
('lojafortnite', 'items_returning', 'Returning Items', 'Sends an alert when items return to the shop.',          FALSE),
('lojafortnite', 'items_leaving',   'Leaving Items',   'Sends an alert when items are about to leave the shop.', FALSE);
