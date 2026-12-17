// Like many real suites: reset the "database" once before every run.
const fs = require('node:fs');
const path = require('node:path');
exports.mochaHooks = {
  beforeAll() {
    fs.rmSync(path.join(__dirname, '..', '.db'), { force: true });
  },
};
