const { join } = require('path');
const { homedir } = require('os');

/**
 * Keep browser downloads in the real user cache, not a sandbox temp path.
 */
module.exports = {
  cacheDirectory: join(homedir(), '.cache', 'puppeteer'),
};
