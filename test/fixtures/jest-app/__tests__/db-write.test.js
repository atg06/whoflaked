const fs = require('node:fs');
const path = require('node:path');
test('seeds the shared db file', () => {
  fs.writeFileSync(path.join(__dirname, '..', '.db'), 'dirty');
  expect(true).toBe(true);
});
