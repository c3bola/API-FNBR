-- Cada streamer decide a própria estratégia: quantos resgates por pessoa, quantos por live e se só valem com a live no ar.
ALTER TABLE gamification.tb_fortcards_stream_reward ADD COLUMN IF NOT EXISTS max_per_viewer INT;
-- Quem já tinha o canal conectado continua com o limite que valia para todos.
UPDATE gamification.tb_fortcards_stream_reward SET max_per_viewer = COALESCE(
    (SELECT LEAST(GREATEST((config_data->'twitch'->>'maxPerViewer')::int, 0), 1000) FROM bot_engine.tb_bot WHERE id_bot = 'fortcards'), 1) WHERE max_per_viewer IS NULL;
ALTER TABLE gamification.tb_fortcards_stream_reward ALTER COLUMN max_per_viewer SET DEFAULT 1;
ALTER TABLE gamification.tb_fortcards_stream_reward ALTER COLUMN max_per_viewer SET NOT NULL;
ALTER TABLE gamification.tb_fortcards_stream_reward ADD COLUMN IF NOT EXISTS max_per_stream INT NOT NULL DEFAULT 0;
COMMENT ON COLUMN gamification.tb_fortcards_stream_reward.max_per_viewer IS 'Redemptions of the same person in one stream. Zero for no limit.';
COMMENT ON COLUMN gamification.tb_fortcards_stream_reward.max_per_stream IS 'Redemptions of everybody in one stream. Zero for no limit.';

ALTER TABLE gamification.tb_fortcards_streamer ADD COLUMN IF NOT EXISTS only_live BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE gamification.tb_fortcards_streamer ADD COLUMN IF NOT EXISTS live_started_at TIMESTAMPTZ;
ALTER TABLE gamification.tb_fortcards_streamer ADD COLUMN IF NOT EXISTS live_ended_at TIMESTAMPTZ;
COMMENT ON COLUMN gamification.tb_fortcards_streamer.only_live IS 'Choice of the streamer: redemptions only count while the stream is on.';
COMMENT ON COLUMN gamification.tb_fortcards_streamer.live_ended_at IS 'Null while the stream of live_started_at is on.';
