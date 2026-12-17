// Used with: whoflaked --runner mocha -- --config config/math-only.mocharc.cjs
module.exports = {
  spec: ['test/math.test.js'],
  require: ['./test/hooks.cjs'],
  timeout: 4000,
};
