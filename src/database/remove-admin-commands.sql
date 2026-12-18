-- Script idempotente para remover comandos administrativos descontinuados em bancos existentes.
-- Esses fluxos passam a ser administrados exclusivamente pelo Painel Administrativo.
-- Mantém todos os comandos da comunidade/Clubinho e os atalhos operacionais rápidos no chat do GuardaOi.

BEGIN;

DELETE FROM bot_engine.tb_command c
USING bot_engine.tb_module m
WHERE c.fk_id_module = m.id_module
  AND NOT c.is_custom
  AND (
    (m.fk_id_bot = 'fortme' AND c.command_trigger IN (
      '/addcapaglobal', '/addtemporada', '/settemporada', '/addelemental', '/configelemental',
      '/buildcards', '/configmosaico', '/registertryhardimage', '/sendrank', '/broadcast',
      '/config', '/addadmin', '/rmadmin'
    ))
    OR
    (m.fk_id_bot IN ('guardaoi', 'ioguard') AND c.command_trigger IN (
      '/editban', '/blacklist', '/rmblacklist',
      '/agendarnoturno', '/listagendamentos', '/nightmodeon', '/nightmodeoff', '/nightmodestatus',
      '/openmessage', '/closemessage', '/rgatendimento',
      '/addpartner', '/rmpartner', '/listpartners', '/partnerposts',
      '/getidmsg', '/groupstatus', '/extra', '/extradel',
      '/settag', '/listclub', '/rmclub', '/config', '/logoi',
      '/registergroup', '/unregistergroup', '/listgroups',
      '/addadmin', '/rmadmin', '/listadmins'
    ))
    OR
    (m.fk_id_bot = 'sorteio' AND c.command_trigger IN (
      '/novosorteio', '/sorteios', '/participantes', '/register', '/setcusto',
      '/sub', '/assinaturas', '/suspend', '/setbase', '/sincronizarsub', '/revogesub',
      '/adduser', '/newadm', '/admins', '/log'
    ))
  );

COMMIT;
