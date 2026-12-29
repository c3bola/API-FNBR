// Garante que as rotas Express e o OpenAPI descrevem a mesma API.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const yaml = require('js-yaml');

process.env.JWT_SECRET ??= 'contract-test';
process.env.FNBR_API_TOKEN ??= 'contract-test';
const { default: app, PANEL_PREFIXES, SERVICE_PREFIXES, SITE_PREFIX, AWARDS_SITE_PREFIX, FORTCARDS_SITE_PREFIX, CLUB_SITE_PREFIX } = require('../dist/apifnbr.js');

const spec = yaml.load(fs.readFileSync('contract/openapi.yaml', 'utf8'));
const belongs = (prefixes, path) => prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
const sitePrefixes = [SITE_PREFIX, AWARDS_SITE_PREFIX, FORTCARDS_SITE_PREFIX, CLUB_SITE_PREFIX];
const managed = [...PANEL_PREFIXES, ...SERVICE_PREFIXES, ...sitePrefixes];
const isPublic = ({ path }) => belongs(sitePrefixes, path) && !belongs(sitePrefixes.map((p) => `${p}/me`), path);

const documented = Object.entries(spec.paths).flatMap(([path, item]) => Object.keys(item).map((method) => ({ path, method, operation: item[method] })))
  .filter(({ path }) => belongs(managed, path));

function expressRoutes() {
  // Express 5: o roteador é `app.router` e cada camada responde a `match(path)`.
  const matches = (layer, path) => layer.match(path);
  const routers = app.router.stack.filter((layer) => layer.name === 'router' && matches(layer, '/api/v1/anything') && !matches(layer, '/api/v2'));
  return routers.flatMap((layer) => layer.handle.stack).filter((layer) => layer.route)
    .flatMap(({ route }) => Object.keys(route.methods).map((method) => `${method} ${route.path.replace(/:(\w+)/g, '{$1}')}`))
    .filter((key) => belongs(managed, key.split(' ')[1]));
}

test('every managed route is documented, and every documented one exists', () => {
  assert.ok(documented.length > 100);
  assert.deepEqual(expressRoutes().sort(), documented.map(({ method, path }) => `${method} ${path}`).sort());
});

test('every managed operation refuses anonymous requests, except the public pages of the site', async (t) => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  for (const { path, method } of documented.filter((item) => !isPublic(item))) {
    const url = base + path.replace(/\{\w+\}/g, '1');
    for (const headers of [{}, { authorization: 'Bearer invalid' }]) {
      const response = await fetch(url, { method: method.toUpperCase(), headers });
      assert.equal(response.status, 401, `${method} ${path}`);
    }
  }
});

test('every panel route says who can open it', () => {
  const { panelRule } = require('../dist/shared/middlewares/panel-access.js');
  const without = documented.filter(({ path }) => belongs(PANEL_PREFIXES, path)).filter(({ method, path }) => !panelRule(method, path.replace(/\{\w+\}/g, 'x')));
  assert.deepEqual(without.map(({ method, path }) => `${method} ${path}`), [], 'sem regra, a rota fica só com o SuperAdmin');
});

test('service operations declare the service token', () => {
  for (const { path, operation } of documented.filter(({ path }) => belongs(SERVICE_PREFIXES, path))) {
    assert.deepEqual(operation.security, [{ serviceToken: [] }], path);
  }
});

test('the public operations of the site only read and declare that they need no token', () => {
  for (const { path, method, operation } of documented.filter(isPublic)) {
    assert.equal(method, 'get', path);
    assert.deepEqual(operation.security, [], path);
  }
});

test('the health check tells the version of package.json that is running', async (t) => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => server.close());
  const health = await (await fetch(`http://127.0.0.1:${server.address().port}/health`)).json();
  assert.equal(health.version, require('../package.json').version);
  assert.match(String(health.commit), /^([0-9a-f]{7,}|null)$/);
});
