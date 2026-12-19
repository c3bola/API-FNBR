-- Fabric: cópias de modelos e prévia desenhada pelo image-worker. Aditiva e repetível.

-- Uma cópia tem código próprio, mas recebe os mesmos dados do modelo de origem. NULL = o próprio código.
ALTER TABLE bot_engine.tb_render_template ADD COLUMN IF NOT EXISTS base_code VARCHAR(50);

-- Fila curta: a API apaga cada linha depois de ler, e as esquecidas depois de alguns minutos.
CREATE TABLE IF NOT EXISTS bot_engine.tb_render_preview (
    id_preview UUID PRIMARY KEY DEFAULT public.uuid_generate_v4(),
    kind VARCHAR(10) NOT NULL CHECK (kind IN ('card', 'mosaic')),
    width INT NOT NULL CHECK (width BETWEEN 1 AND 4096),
    height INT NOT NULL CHECK (height BETWEEN 1 AND 4096),
    canvas_json JSONB NOT NULL,             -- Rascunho: nunca vira versão
    payload JSONB NOT NULL,                 -- Dados de exemplo
    status VARCHAR(10) NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'done', 'failed')),
    image BYTEA,
    cell_size INT,                          -- Lado de cada carta do mosaico na imagem final, em pixels
    error_message VARCHAR(500),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_render_preview_queue ON bot_engine.tb_render_preview (created_at) WHERE status = 'queued';
