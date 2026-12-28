-- Álbuns ilustrados: o bloqueio de cópia do site é escolhido no painel, em cada álbum. Começa desligado, também nos que já existem.
-- Aditiva e repetível; a versão anterior da API ignora a coluna.
ALTER TABLE gamification.tb_fortcards_story ADD COLUMN IF NOT EXISTS copy_guard_enabled BOOLEAN NOT NULL DEFAULT FALSE;
COMMENT ON COLUMN gamification.tb_fortcards_story.copy_guard_enabled IS 'O site dificulta copiar, imprimir e capturar o álbum. Não impede uma captura feita pelo aparelho.';
