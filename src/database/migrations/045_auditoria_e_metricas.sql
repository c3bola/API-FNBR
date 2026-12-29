-- Auditoria do que as pessoas mudam e contagem das mensagens dos grupos, cada uma no seu schema.
-- Aditiva e repetível; a versão anterior da API não conhece as tabelas.
-- Nenhuma tabela daqui tem chave estrangeira: apagar uma pessoa, um grupo ou um card não apaga o registro, e `db:import-legacy`,
-- que recria os outros schemas, não toca nestes.
CREATE SCHEMA IF NOT EXISTS audit;
CREATE SCHEMA IF NOT EXISTS metrics;

CREATE TABLE IF NOT EXISTS audit.tb_event (
    id_event BIGSERIAL PRIMARY KEY,
    origin VARCHAR(10) NOT NULL CHECK (origin IN ('panel', 'bot', 'system')),
    area VARCHAR(20) NOT NULL,
    action VARCHAR(150) NOT NULL,           -- Método e rota: 'PUT /commands/:commandId'
    summary VARCHAR(300) NOT NULL,
    target_id VARCHAR(150),
    target_name VARCHAR(300),               -- Como se chamava na hora
    actor_id UUID,
    actor_name VARCHAR(255),
    bot_id VARCHAR(50),
    changes JSONB NOT NULL DEFAULT '[]',    -- [{ field, before, after }], sem segredos nem documentos
    details JSONB NOT NULL DEFAULT '[]',    -- O que foi enviado, quando não há estado anterior para comparar
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
COMMENT ON TABLE audit.tb_event IS 'Administrative changes made by people in the panel and in the bots. Kept for 12 months.';
CREATE INDEX IF NOT EXISTS idx_audit_event_created ON audit.tb_event (created_at);
CREATE INDEX IF NOT EXISTS idx_audit_event_area ON audit.tb_event (area, id_event DESC);
CREATE INDEX IF NOT EXISTS idx_audit_event_actor ON audit.tb_event (actor_id, id_event DESC);

-- Áreas que também vão para o Telegram. Nenhuma, até alguém escolher.
CREATE TABLE IF NOT EXISTS audit.tb_telegram_area (area VARCHAR(20) PRIMARY KEY);

-- Só contagem: o texto das mensagens nunca sai do gateway. Dias e horas de Brasília; os ids são os do Telegram.
CREATE TABLE IF NOT EXISTS metrics.tb_member_day (
    chat_id BIGINT NOT NULL,
    telegram_user_id BIGINT NOT NULL,
    day DATE NOT NULL,
    messages INT NOT NULL,
    spaced_messages INT NOT NULL,           -- Com pelo menos 30 segundos desde a última que valeu
    PRIMARY KEY (chat_id, day, telegram_user_id)
);
COMMENT ON TABLE metrics.tb_member_day IS 'Messages per person, group and day. Kept for 12 months.';
CREATE INDEX IF NOT EXISTS idx_metrics_member_day_user ON metrics.tb_member_day (telegram_user_id, day);
CREATE INDEX IF NOT EXISTS idx_metrics_member_day_day ON metrics.tb_member_day (day);

CREATE TABLE IF NOT EXISTS metrics.tb_group_hour (
    chat_id BIGINT NOT NULL,
    day DATE NOT NULL,
    hour SMALLINT NOT NULL CHECK (hour BETWEEN 0 AND 23),
    messages INT NOT NULL DEFAULT 0,
    joins INT NOT NULL DEFAULT 0,
    leaves INT NOT NULL DEFAULT 0,
    PRIMARY KEY (chat_id, day, hour)
);
COMMENT ON TABLE metrics.tb_group_hour IS 'Totals of each group per hour. Kept forever.';

CREATE TABLE IF NOT EXISTS metrics.tb_group_day (
    chat_id BIGINT NOT NULL,
    day DATE NOT NULL,
    active_members INT NOT NULL,            -- Quantas pessoas escreveram: continua certo depois que os dados por pessoa vencem
    PRIMARY KEY (chat_id, day)
);

CREATE TABLE IF NOT EXISTS metrics.tb_person (
    telegram_user_id BIGINT PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    username VARCHAR(100),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
COMMENT ON TABLE metrics.tb_person IS 'Name of who wrote, also of people who never used a bot. Removed with their last count.';

-- Um lote reenviado depois de uma falha de rede conta uma vez só.
CREATE TABLE IF NOT EXISTS metrics.tb_batch (
    id_batch UUID PRIMARY KEY,
    received_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO iam.tb_permission (code, label, section, route, icon, sort_order, category, description) VALUES
('metrics.view', 'Métricas dos grupos', 'COMUNIDADE', '/metricas', 'ChartColumn', 25, 'community_mgmt', 'Mensagens, pessoas ativas, entradas e saídas de cada grupo'),
('audit.view', 'Auditoria', 'FERRAMENTAS', '/auditoria', 'ScrollText', 83, 'community_mgmt', 'Histórico do que cada pessoa mudou no painel e pelos bots')
ON CONFLICT (code) DO NOTHING;

INSERT INTO iam.tb_role_permission (fk_id_role, fk_id_permission)
SELECT r.id_role, p.id_permission FROM iam.tb_role r CROSS JOIN iam.tb_permission p WHERE r.is_admin AND p.code IN ('metrics.view', 'audit.view')
ON CONFLICT DO NOTHING;
