// npm run generate:api
// npm run dev
import 'reflect-metadata';
import app from './apifnbr';
import { testDatabaseConnection, pool } from './infra/database/postgres.config'; 
import { startAwardsSkins, stopAwardsSkins } from './modules/awards/awards.skins';
import { startComboImages, stopComboImages } from './modules/combos/combos.service';
import { startElementalScheduler, stopElementalScheduler } from './modules/contents/elemental-scheduler';
import { startKnowledgeScheduler, stopKnowledgeScheduler } from './modules/knowledge/knowledge.scheduler';
import { startMercadoPagoRetries, stopMercadoPagoRetries } from './modules/mercado-pago/mercado-pago.scheduler';
import { fortcardsGroups } from './modules/fortcards/fortcards.groups';
import { renderService } from './modules/render/render.service';
import { registerReplayIngestion, stopReplayIngestion } from './modules/replays/replays.bootstrap';
const PORT = process.env.PORT || 3000;

async function bootstrap() {
  await testDatabaseConnection();
  await renderService.ensureAllDefaults().catch((err) => console.warn('[Render] Não foi possível garantir templates padrão:', err));
  // Os eventos do FortCards seguem as regras desta versão; sem a migração `024` aplicada, só ficam para a próxima vez.
  await fortcardsGroups.classify().catch((err) => console.warn('[FortCards] Não foi possível classificar os eventos:', err));
  await registerReplayIngestion(app, true);
  startElementalScheduler();
  startMercadoPagoRetries();
  startComboImages();
  startKnowledgeScheduler();
  startAwardsSkins();

  const server = app.listen(PORT, () => {
    console.log(`[Server] Aplicação rodando na porta ${PORT}`);
    console.log(`[Server] Ambiente: ${process.env.NODE_ENV || 'development'}`);
  });

  const gracefulShutdown = async (signal: string) => {
    console.log(`\n[Server] Recebido sinal ${signal}. Iniciando desligamento gracioso...`);

    server.close(async () => {
      console.log('[Server] Servidor HTTP fechado. Recusando novas requisições.');

      try {
        stopElementalScheduler();
        stopMercadoPagoRetries();
        stopComboImages();
        stopAwardsSkins();
        stopKnowledgeScheduler();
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
