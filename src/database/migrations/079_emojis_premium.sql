-- Emojis premium do Telegram registrados pelo /registraemoji do GuardaOi, para usar nos textos dos bots.
-- Aditiva e repetível.

CREATE TABLE IF NOT EXISTS bot_engine.tb_custom_emoji (
    id_emoji   VARCHAR(32) PRIMARY KEY,
    -- Emoji comum que o Telegram mostra onde o premium não pode aparecer.
    emoji      VARCHAR(32) NOT NULL,
    title      VARCHAR(100),
    set_name   VARCHAR(64),
    set_title  VARCHAR(128),
    format     VARCHAR(10) NOT NULL CHECK (format IN ('static', 'animated', 'video')),
    position   INTEGER NOT NULL DEFAULT 0,
    image_url  TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_custom_emoji_set ON bot_engine.tb_custom_emoji (set_name, position);

INSERT INTO bot_engine.tb_command (fk_id_module, command_trigger, aliases, description, access_level, min_access_level)
SELECT m.id_module, '/registraemoji', ARRAY['/registroemoji'], 'Registra o pacote de um emoji premium: /registraemoji + emoji', 'admin', 'admin'
FROM bot_engine.tb_bot b JOIN bot_engine.tb_module m ON m.fk_id_bot = b.id_bot AND m.code = 'geral'
WHERE b.category = 'Moderação'
ON CONFLICT (fk_id_module, command_trigger) DO NOTHING;

INSERT INTO iam.tb_permission (code, label, section, route, icon, sort_order, category, description) VALUES
('tools.emojis', 'Emojis premium', 'FERRAMENTAS', '/ferramentas/emojis', 'Smile', 82, 'tools', 'Emojis premium do Telegram registrados pelo GuardaOi, para usar nos textos dos bots')
ON CONFLICT (code) DO NOTHING;

INSERT INTO iam.tb_role_permission (fk_id_role, fk_id_permission)
SELECT r.id_role, p.id_permission FROM iam.tb_role r CROSS JOIN iam.tb_permission p WHERE r.is_admin AND p.code = 'tools.emojis'
ON CONFLICT DO NOTHING;
