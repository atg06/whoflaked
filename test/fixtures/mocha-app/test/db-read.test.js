const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
describe('db read', () => {
  it('db file is absent on a clean checkout', () => {
    assert.equal(fs.existsSync(path.join(__dirname, '..', '.db')), false);
  });
});
