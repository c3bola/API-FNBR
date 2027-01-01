// npm run generate:api
// npm run dev
import 'reflect-metadata';
import app from './apifnbr';
import { testDatabaseConnection, pool } from './infra/database/postgres.config'; 
import { auditSettled } from './modules/audit/audit.middleware';
import { startRetention, stopRetention } from './modules/audit/retention';
import { startAwardsSkins, stopAwardsSkins } from './modules/awards/awards.skins';
import { startComboImages, stopComboImages } from './modules/combos/combos.service';
import { startElementalScheduler, stopElementalScheduler } from './modules/contents/elemental-scheduler';
import { startKnowledgeScheduler, stopKnowledgeScheduler } from './modules/knowledge/knowledge.scheduler';
import { startMercadoPagoRetries, stopMercadoPagoRetries } from './modules/mercado-pago/mercado-pago.scheduler';
import { fortcardsCatalog } from './modules/fortcards/fortcards.catalog';
import { startFortcardsIssues, stopFortcardsIssues } from './modules/fortcards/fortcards.issues';
import { startFortcardsMemberships, stopFortcardsMemberships } from './modules/fortcards/fortcards.membership';
import { startFortcardsNotices, stopFortcardsNotices } from './modules/fortcards/fortcards.notice-sender';
import { startFortcardsQualify, stopFortcardsQualify } from './modules/fortcards/fortcards.qualify';
import { startFortcardsSchedules, stopFortcardsSchedules } from './modules/fortcards/fortcards.schedules';
import { startFortcardsShop, stopFortcardsShop } from './modules/fortcards/fortcards.shop';
import { startLojafortnite, stopLojafortnite } from './modules/lojafortnite/lojafortnite.scheduler';
import { startGroupResets, stopGroupResets } from './modules/games/games.groups';
import { startSecretStats, stopSecretStats } from './modules/games/games.secret-stats';
import { startGameScores, stopGameScores } from './modules/games/games.telegram';
import { startGameTraining, stopGameTraining } from './modules/games/games.training';
import { renderService } from './modules/render/render.service';
import { startFortcardsSiteImages, stopFortcardsSiteImages } from './modules/fortcards/fortcards.site-images';
import { loadCoins } from './modules/fortcards/fortcards.coins';
import { loadRarities } from './modules/fortcards/fortcards.rarities';
import { renumberCards } from './modules/fortcards/fortcards.numbering';
import { fortcardsStory, startFortcardsStories, stopFortcardsStories } from './modules/fortcards/fortcards.story';
import { startTwitch, stopTwitch } from './modules/twitch/twitch.streamers';
import { registerReplayIngestion, stopReplayIngestion } from './modules/replays/replays.bootstrap';
const PORT = process.env.PORT || 3000;

async function bootstrap() {
  await testDatabaseConnection();
  await renderService.ensureAllDefaults().catch((err) => console.warn('[Render] Não foi possível garantir templates padrão:', err));
  // Origens e eventos do FortCards seguem as regras desta versão; sem a migração `025` aplicada, só ficam para a próxima vez.
  await fortcardsCatalog.sync().catch((err) => console.warn('[FortCards] Não foi possível sincronizar os cards:', err));
  await loadCoins().catch((err) => console.warn('[FortCards] Não foi possível ler as moedas editadas; valem as originais:', err));
  await loadRarities().catch((err) => console.warn('[FortCards] Não foi possível ler as raridades editadas; valem as originais:', err));
  await renumberCards().catch((err) => console.warn('[FortCards] Não foi possível renumerar os cards:', err));
  await fortcardsStory.ensureDefaults().catch((err) => console.warn('[FortCards] Não foi possível criar os álbuns ilustrados:', err));
  await registerReplayIngestion(app, true);
  startElementalScheduler();
  startFortcardsSchedules();
  startFortcardsMemberships();
  startFortcardsQualify();
  startFortcardsNotices();
  startFortcardsShop();
  startFortcardsIssues();
  startTwitch();
  startLojafortnite();
  startGameScores();
  startGroupResets();
  startSecretStats();
  startGameTraining();
  startMercadoPagoRetries();
  startComboImages();
  startKnowledgeScheduler();
  startAwardsSkins();
  startRetention();

  const server = app.listen(PORT, () => {
    console.log(`[Server] Aplicação rodando na porta ${PORT}`);
    console.log(`[Server] Ambiente: ${process.env.NODE_ENV || 'development'}`);
    // O image-worker busca as artes nesta API: só depois de ela atender.
    startFortcardsStories();
    startFortcardsSiteImages();
  });

  const gracefulShutdown = async (signal: string) => {
    console.log(`\n[Server] Recebido sinal ${signal}. Iniciando desligamento gracioso...`);

    server.close(async () => {
      console.log('[Server] Servidor HTTP fechado. Recusando novas requisições.');

      try {
        stopElementalScheduler();
        stopFortcardsSchedules();
        stopFortcardsMemberships();
        stopFortcardsQualify();
        stopFortcardsNotices();
        stopFortcardsShop();
        stopFortcardsIssues();
        stopTwitch();
        stopLojafortnite();
        stopGameScores();
        stopGroupResets();
        stopSecretStats();
        stopGameTraining();
        stopFortcardsStories();
        stopFortcardsSiteImages();
        stopMercadoPagoRetries();
        stopComboImages();
        stopAwardsSkins();
        stopKnowledgeScheduler();
        stopRetention();
        await auditSettled();
        await stopReplayIngestion();
        await pool.end();
        console.log('[Database] Pool de conexões do PostgreSQL encerrado.');
        process.exit(0);
      } catch (err) {
        console.error('[Database] Erro ao fechar as conexões:', err);
        process.exit(1);
      }
    });

    setTimeout(() => {
      console.error('[Server] Desligamento forçado após timeout.');
      process.exit(1);
    }, 10000);
  };
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
}

bootstrap();
