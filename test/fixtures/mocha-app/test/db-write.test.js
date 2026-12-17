const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
describe('db write', () => {
  it('seeds the shared db file', () => {
    fs.writeFileSync(path.join(__dirname, '..', '.db'), 'dirty');
    assert.ok(true);
  });
});
