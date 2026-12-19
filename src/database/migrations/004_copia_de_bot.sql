-- Cópia de bot: origem da cópia e bot responsável por atendimentos e sorteios. Aditiva e repetível.

-- Uma cópia roda o mesmo código da origem. Rotinas da comunidade (assinaturas) ficam só com o original.
ALTER TABLE bot_engine.tb_bot ADD COLUMN IF NOT EXISTS fk_id_source_bot VARCHAR(50) REFERENCES bot_engine.tb_bot(id_bot) ON DELETE RESTRICT;

-- Quem abriu o atendimento é quem responde. Os anteriores são todos do GuardaOi.
ALTER TABLE community.tb_ticket ADD COLUMN IF NOT EXISTS fk_id_bot VARCHAR(50) NOT NULL DEFAULT 'guardaoi' REFERENCES bot_engine.tb_bot(id_bot) ON DELETE RESTRICT;

-- Só o bot que publicou a mensagem do sorteio consegue editá-la. Vazio: o bot de sorteios original.
ALTER TABLE economy.tb_giveaway ADD COLUMN IF NOT EXISTS fk_id_bot VARCHAR(50) REFERENCES bot_engine.tb_bot(id_bot) ON DELETE SET NULL;
