import { renderCard, type CardPayload } from './card.js';
import { env } from './env.js';
import { PermanentError } from './errors.js';
import { deliver, reportFailure } from './gateway.js';
import { renderMosaic, type MosaicPayload, type MosaicReport } from './mosaic.js';
import { Queue, type Job } from './queue.js';

const IDLE_MS = 700;
const ERROR_MS = 5_000;

export class Worker {
  private readonly queue = new Queue();
  private running = false;
  private loops: Promise<void>[] = [];

  start(): void {
    this.running = true;
    this.loops = Array.from({ length: env.concurrency }, () => this.loop());
  }

  /** Termina o que já foi reservado antes de sair. */
  async stop(): Promise<void> {
    this.running = false;
    await Promise.all(this.loops);
    await this.queue.close();
  }

  /** Alguém espera a prévia com a tela aberta, então ela passa na frente da fila. */
  private async preview(): Promise<boolean> {
    const preview = await this.queue.claimPreview();
    if (!preview) return false;
    try {
      const report: MosaicReport = { cellSize: null };
      const image = preview.kind === 'mosaic' ? await renderMosaic(preview.payload as MosaicPayload, preview.template, report)
        : await renderCard(preview.template, preview.payload as CardPayload, preview.output);
      await this.queue.finishPreview(preview.id, { image, cellSize: report.cellSize });
    } catch (error) {
      console.warn('[Worker] A prévia falhou.', { message: error instanceof Error ? error.message : error });
      await this.queue.finishPreview(preview.id, { error: error instanceof PermanentError ? error.message : 'uma das imagens não pôde ser carregada.' });
    }
    return true;
  }

  /** Processa uma prévia ou um job, se houver. */
  async next(): Promise<boolean> {
    if (await this.preview()) return true;
    const job = await this.queue.claim();
    if (!job) return false;
    const startedAt = Date.now();
    try {
      if (job.attempt > job.maxAttempts) throw new PermanentError('O processo foi interrompido em todas as tentativas.');
      const image = await this.render(job);
      const destination = await this.queue.ready(job);
      if (!destination) return true;
      await deliver(destination, image);
      console.log('[Worker] Imagem entregue.', { job: job.id, kind: job.kind, attempt: job.attempt, ms: Date.now() - startedAt, bytes: image.length });
    } catch (error) {
      await this.recover(job, error);
    }
    return true;
  }

  private async render(job: Job): Promise<Buffer> {
    const template = job.templateVersionId ? await this.queue.template(job.templateVersionId) : null;
    if (job.kind === 'mosaic') return renderMosaic(job.payload as MosaicPayload, template);
    if (!template) throw new PermanentError('O modelo do card não existe mais.');
    return renderCard(template, job.payload as CardPayload);
  }

  private async recover(job: Job, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : 'Erro desconhecido';
    const isFinal = error instanceof PermanentError || job.attempt >= job.maxAttempts;
    console.error('[Worker] O job falhou.', { job: job.id, kind: job.kind, attempt: job.attempt, isFinal, message });
    if (!isFinal) return this.queue.retry(job, message, 5 * 4 ** (job.attempt - 1));
    const destination = await this.queue.fail(job, message);
    if (destination) {
      await reportFailure(destination).catch((reason: Error) => console.error('[Worker] O aviso de falha não chegou.', { job: job.id, message: reason.message }));
    }
  }

  private async loop(): Promise<void> {
    while (this.running) {
      let wait = 0;
      try {
        if (!await this.next()) wait = IDLE_MS;
      } catch (error) {
        console.error('[Worker] Fila indisponível.', { message: error instanceof Error ? error.message : error });
        wait = ERROR_MS;
      }
      if (wait && this.running) await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}
