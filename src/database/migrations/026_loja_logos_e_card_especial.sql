-- Loja do FortCards, modelo próprio por card e logo de cada aplicativo.
-- Aditiva e repetível; a versão anterior da API ignora o que é novo.

ALTER TABLE gamification.tb_fortcards_card ADD COLUMN IF NOT EXISTS template_code VARCHAR(50);
COMMENT ON COLUMN gamification.tb_fortcards_card.template_code IS 'Modelo do Fabric só deste card, no lugar do escolhido para o comando. NULL usa o do comando.';

-- 'shop': compra na loja do site. 'reset': a pessoa apagou a própria coleção e o saldo voltou a zero.
ALTER TABLE gamification.tb_fortcards_statement DROP CONSTRAINT IF EXISTS tb_fortcards_statement_origin_check;
ALTER TABLE gamification.tb_fortcards_statement ADD CONSTRAINT tb_fortcards_statement_origin_check
    CHECK (origin IN ('start', 'free', 'card', 'daily', 'quest', 'bonus', 'shop', 'reset'));

-- Skins que estão na Loja de Itens do jogo agora. A API troca o conteúdo inteiro a cada consulta (`fortcards.shop.ts`).
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_shop (
    fk_id_cosmetic INT PRIMARY KEY REFERENCES cosmetics.tb_cosmetic(id_cosmetic) ON DELETE CASCADE,
    price INT CHECK (price > 0),                       -- V-Bucks da skin vendida sozinha; nulo se só vem em pacote
    bundle_name VARCHAR(150),                          -- Pacote em que ela vem, quando não é vendida sozinha
    section VARCHAR(150) NOT NULL DEFAULT '',          -- Seção da loja, como "Marvel"
    position INT NOT NULL DEFAULT 0,
    in_at TIMESTAMPTZ NOT NULL,
    out_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_shop_sync (
    id_sync INT PRIMARY KEY DEFAULT 1 CHECK (id_sync = 1),
    shop_date TIMESTAMPTZ NOT NULL,                    -- Dia da loja, informado pela origem
    synced_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Sem linha, o aplicativo mostra o logo da comunidade, que já vem nele.
CREATE TABLE IF NOT EXISTS community.tb_app_logo (
    app VARCHAR(20) PRIMARY KEY CHECK (app IN ('panel', 'elementario', 'fortcards')),
    image_url TEXT NOT NULL,
    fk_id_updated_by UUID REFERENCES iam.tb_user(id_user) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
