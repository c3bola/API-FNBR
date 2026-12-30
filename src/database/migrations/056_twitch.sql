-- Integração com a Twitch: login, cards por Pontos do Canal (benefício do Clubinho) e overlay para o OBS e o vMix.
INSERT INTO iam.tb_auth_provider (code, name) VALUES ('twitch', 'Twitch') ON CONFLICT (code) DO NOTHING;

-- Quem entrou só pela Twitch também tem nome e foto. As colunas são as mesmas.
CREATE OR REPLACE VIEW iam.vw_user_profile AS
SELECT u.id_user, u.status, u.created_at,
       r.name AS role_name, r.is_admin, r.is_owner,
       i.provider_user_id::bigint AS telegram_id,
       COALESCE(NULLIF(BTRIM(i.provider_data->>'first_name'), ''), NULLIF(BTRIM(i.provider_data->>'last_name'), ''),
                NULLIF(i.provider_data->>'username', ''), NULLIF(NULLIF(BTRIM(u.metadata->>'real_name'), ''), 'Usuário'),
                NULLIF(BTRIM(g.provider_data->>'first_name'), ''), NULLIF(BTRIM(w.provider_data->>'first_name'), ''),
                'Usuário #' || RIGHT(i.provider_user_id, 4), 'Usuário') AS name,
       i.provider_data->>'username' AS username,
       COALESCE(NULLIF(i.provider_data->>'photo_url', ''), g.provider_data->>'photo_url', w.provider_data->>'photo_url') AS avatar_url
FROM iam.tb_user u
JOIN iam.tb_role r ON r.id_role = u.fk_id_role
LEFT JOIN iam.tb_user_identity i ON i.fk_id_user = u.id_user AND i.provider = 'telegram'
LEFT JOIN iam.tb_user_identity g ON g.fk_id_user = u.id_user AND g.provider = 'google'
LEFT JOIN iam.tb_user_identity w ON w.fk_id_user = u.id_user AND w.provider = 'twitch';

-- Cards que o assinante pode dar na live a cada ciclo do plano (`cycle_days`). Não acumulam.
ALTER TABLE economy.tb_club_plan_version ADD COLUMN IF NOT EXISTS stream_coupon_quota INT NOT NULL DEFAULT 0 CHECK (stream_coupon_quota BETWEEN 0 AND 10000);
ALTER TABLE economy.tb_club_plan_version ADD COLUMN IF NOT EXISTS stream_star_quota INT NOT NULL DEFAULT 0 CHECK (stream_star_quota BETWEEN 0 AND 10000);

CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_streamer (
    fk_id_user UUID PRIMARY KEY REFERENCES iam.tb_user(id_user) ON DELETE CASCADE,
    twitch_id VARCHAR(50) NOT NULL UNIQUE,
    login VARCHAR(100) NOT NULL,
    channel_name VARCHAR(100) NOT NULL,
    avatar_url TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'revoked', 'disconnected')),
    is_blocked BOOLEAN NOT NULL DEFAULT FALSE,
    -- Cifrados pela API (`twitch.client.ts`).
    access_token TEXT,
    refresh_token TEXT,
    token_expires_at TIMESTAMPTZ,
    overlay_token VARCHAR(64) NOT NULL UNIQUE,
    overlay_seen_at TIMESTAMPTZ,
    checked_at TIMESTAMPTZ,                 -- Última conferência do canal na Twitch
    connected_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
COMMENT ON TABLE gamification.tb_fortcards_streamer IS 'Twitch channel of a member who gives cards with channel points.';

CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_stream_reward (
    fk_id_user UUID NOT NULL REFERENCES gamification.tb_fortcards_streamer(fk_id_user) ON DELETE CASCADE ON UPDATE CASCADE,
    coin VARCHAR(10) NOT NULL CHECK (coin IN ('coupon', 'star')),
    is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    cost INT NOT NULL CHECK (cost > 0),
    title VARCHAR(45) NOT NULL,
    twitch_reward_id VARCHAR(100) UNIQUE,   -- Nulo enquanto não existe no canal
    applied JSONB,                          -- O que foi enviado por último à Twitch
    error TEXT,
    PRIMARY KEY (fk_id_user, coin)
);

-- Cada resgate entra uma vez, pelo ID da Twitch. É também a origem do card no histórico da coleção.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_stream_redemption (
    id_redemption VARCHAR(100) PRIMARY KEY,
    fk_id_streamer UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    channel_name VARCHAR(100) NOT NULL,
    twitch_reward_id VARCHAR(100) NOT NULL,
    coin VARCHAR(10) NOT NULL CHECK (coin IN ('coupon', 'star')),
    cost INT NOT NULL,
    viewer_twitch_id VARCHAR(50) NOT NULL,
    viewer_name VARCHAR(100) NOT NULL,
    fk_id_user UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    fk_id_card INT REFERENCES gamification.tb_fortcards_card(id_card) ON DELETE RESTRICT ON UPDATE CASCADE,
    status VARCHAR(10) NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'delivered', 'refused')),
    reason VARCHAR(10),
    is_settled BOOLEAN DEFAULT FALSE,       -- A Twitch já sabe o resultado; nulo quando se desistiu de avisar
    attempts INT NOT NULL DEFAULT 0,
    next_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    redeemed_at TIMESTAMPTZ NOT NULL,
    decided_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_stream_redemption_card CHECK ((status = 'delivered') = (fk_id_card IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_stream_redemption_due ON gamification.tb_fortcards_stream_redemption (next_at) WHERE is_settled = FALSE;
CREATE INDEX IF NOT EXISTS idx_stream_redemption_streamer ON gamification.tb_fortcards_stream_redemption (fk_id_streamer, coin, decided_at) WHERE status = 'delivered';
CREATE INDEX IF NOT EXISTS idx_stream_redemption_user ON gamification.tb_fortcards_stream_redemption (fk_id_user) WHERE status = 'delivered';
CREATE INDEX IF NOT EXISTS idx_stream_redemption_date ON gamification.tb_fortcards_stream_redemption (created_at DESC);

-- O que o overlay toca. Dura um dia.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_stream_event (
    id_event BIGSERIAL PRIMARY KEY,
    fk_id_user UUID NOT NULL REFERENCES gamification.tb_fortcards_streamer(fk_id_user) ON DELETE CASCADE ON UPDATE CASCADE,
    coin VARCHAR(10) NOT NULL,
    fk_id_card INT NOT NULL REFERENCES gamification.tb_fortcards_card(id_card) ON DELETE CASCADE ON UPDATE CASCADE,
    amount INT NOT NULL,
    viewer VARCHAR(100) NOT NULL,
    is_test BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_stream_event_user ON gamification.tb_fortcards_stream_event (fk_id_user, id_event);

INSERT INTO iam.tb_permission (code, label, section, route, icon, sort_order, category, description) VALUES
('streamers.manage', 'Twitch', 'STREAMERS', '/streamers/twitch', 'Tv', 79, 'community_mgmt', 'Cards por Pontos do Canal da Twitch: configurações, canais e resgates')
ON CONFLICT (code) DO NOTHING;
INSERT INTO iam.tb_role_permission (fk_id_role, fk_id_permission)
SELECT r.id_role, p.id_permission FROM iam.tb_role r CROSS JOIN iam.tb_permission p WHERE r.is_admin AND p.code = 'streamers.manage'
ON CONFLICT DO NOTHING;
