const fs = require('node:fs');
const path = require('node:path');
afterAll(() => { /* nothing cleans up: that is the bug */ });
test('db file is absent on a clean checkout', () => {
  expect(fs.existsSync(path.join(__dirname, '..', '.db'))).toBe(false);
});
