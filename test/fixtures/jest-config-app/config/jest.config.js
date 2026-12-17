// Config in a sub-folder: rootDir points back at the project, and the setup
// file only runs when this config is used.
module.exports = {
  rootDir: '..',
  setupFiles: ['<rootDir>/config/setup.js'],
};
