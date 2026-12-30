// As notas são lidas só no deploy: aqui o erro de escrita aparece antes do commit. Confere também as dos projetos vizinhos, quando existem.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const yaml = require('js-yaml');
const Ajv = require('ajv-draft-04');

const spec = yaml.load(fs.readFileSync('contract/openapi.yaml', 'utf8'));
const repository = path.resolve(__dirname, '../..');
const read = (folder) => fs.existsSync(folder) ? fs.readdirSync(folder).map((name) => ({ file: path.join(folder, name), name, note: JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8')) })) : [];
const own = read(path.join(repository, 'patch-notes'));

test('the current version of the API has a note', () => {
  assert.ok(own.some(({ note }) => note.version === require('../package.json').version));
});

test('every note follows the contract, in its text and in the name of its file', () => {
  const ajv = new (Ajv.default ?? Ajv)({ strict: false, validateFormats: false });
  const validate = ajv.compile({ $ref: '#/components/schemas/DeployNote', components: spec.components });
  const id = new RegExp(spec.paths['/deploy-notes/{noteId}/{project}'].put.parameters.find((item) => item.name === 'noteId').schema.pattern);
  const neighbours = ['bot_gateway', 'fn_admin_panel', 'fortcards-site', 'elementario', 'fnbr-awards'].flatMap((project) => read(path.join(repository, '..', project, 'patch-notes')));
  for (const { file, name, note } of [...own, ...neighbours]) {
    assert.ok(validate(note), `${file}: ${JSON.stringify(validate.errors)}`);
    assert.ok(name.endsWith('.json') && id.test(name.slice(0, -5)) && name.startsWith(note.date), file);
  }
});
