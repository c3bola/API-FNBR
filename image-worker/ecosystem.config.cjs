module.exports = {
  apps: [{
    name: 'fnbr-image-worker',
    script: 'dist/index.js',
    cwd: __dirname,
    exec_mode: 'fork',
    // Para desenhar mais imagens por vez, aumente WORKER_CONCURRENCY ou as instâncias: a fila não entrega o mesmo job duas vezes.
    instances: 1,
    max_memory_restart: '700M',
    kill_timeout: 30000,
    env: { NODE_ENV: 'production' },
  }],
};
