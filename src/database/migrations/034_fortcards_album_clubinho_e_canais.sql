-- FortCards: páginas do álbum ilustrado só para o Clubinho, e a recompensa das missões de canal ligada a continuar nele.
-- Aditiva e repetível; a versão anterior da API ignora as colunas novas e segue gravando sem elas.

-- Álbum ilustrado ---------------------------------------------------------------------------------------------
ALTER TABLE gamification.tb_fortcards_story
    ADD COLUMN IF NOT EXISTS club_access VARCHAR(10) NOT NULL DEFAULT 'none' CHECK (club_access IN ('none', 'percent', 'pages')),
    ADD COLUMN IF NOT EXISTS club_percent INT NOT NULL DEFAULT 50 CHECK (club_percent BETWEEN 1 AND 100),
    ADD COLUMN IF NOT EXISTS club_text VARCHAR(300) NOT NULL DEFAULT 'Esta página está disponível apenas para membros do Clubinho.';
COMMENT ON COLUMN gamification.tb_fortcards_story.club_access IS 'none: liberado para todos; percent: as últimas páginas, na porcentagem de club_percent; pages: as marcadas em is_club.';
ALTER TABLE gamification.tb_fortcards_story_page ADD COLUMN IF NOT EXISTS is_club BOOLEAN NOT NULL DEFAULT FALSE;

-- Missões de canal --------------------------------------------------------------------------------------------
ALTER TABLE gamification.tb_fortcards_quest_done
    ADD COLUMN IF NOT EXISTS chat VARCHAR(64),
    ADD COLUMN IF NOT EXISTS checked_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN IF NOT EXISTS left_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS taken INT NOT NULL DEFAULT 0 CHECK (taken >= 0),
    ADD COLUMN IF NOT EXISTS owed INT NOT NULL DEFAULT 0 CHECK (owed >= 0);
COMMENT ON COLUMN gamification.tb_fortcards_quest_done.chat IS 'Canal ou grupo em que a pessoa entrou. Mudar a missão depois não muda onde ela precisa ficar.';
COMMENT ON COLUMN gamification.tb_fortcards_quest_done.left_at IS 'Saiu do canal: a recompensa está retirada até ela voltar.';
COMMENT ON COLUMN gamification.tb_fortcards_quest_done.taken IS 'Quanto da recompensa já saiu do saldo. Volta junto com a pessoa.';
COMMENT ON COLUMN gamification.tb_fortcards_quest_done.owed IS 'O que não estava no saldo nem em cards. Sai dos próximos ganhos.';
UPDATE gamification.tb_fortcards_quest_done d SET chat = q.chat FROM gamification.tb_fortcards_quest q
WHERE q.id_quest = d.fk_id_quest AND q.kind = 'join' AND d.chat IS NULL;
CREATE INDEX IF NOT EXISTS idx_fortcards_quest_done_check ON gamification.tb_fortcards_quest_done (checked_at) WHERE chat IS NOT NULL;

-- Cards comprados com a recompensa de quem saiu. A cópia sai do álbum e espera aqui; volta quando nenhuma missão a segurar mais.
CREATE TABLE IF NOT EXISTS gamification.tb_fortcards_locked_card (
    fk_id_user UUID NOT NULL,
    fk_id_quest INT NOT NULL,
    fk_id_statement BIGINT NOT NULL REFERENCES gamification.tb_fortcards_statement(id_statement) ON DELETE CASCADE,
    fk_id_card INT NOT NULL REFERENCES gamification.tb_fortcards_card(id_card) ON DELETE RESTRICT,
    covered INT NOT NULL CHECK (covered > 0),          -- Quanto do preço esta missão pagou
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (fk_id_statement, fk_id_quest),
    FOREIGN KEY (fk_id_user, fk_id_quest) REFERENCES gamification.tb_fortcards_quest_done(fk_id_user, fk_id_quest) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_fortcards_locked_card_user ON gamification.tb_fortcards_locked_card (fk_id_user);

ALTER TABLE gamification.tb_fortcards_statement DROP CONSTRAINT IF EXISTS tb_fortcards_statement_origin_check;
ALTER TABLE gamification.tb_fortcards_statement ADD CONSTRAINT tb_fortcards_statement_origin_check
    CHECK (origin IN ('start', 'free', 'card', 'daily', 'quest', 'bonus', 'shop', 'reset', 'left', 'back'));
