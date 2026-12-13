// The HTTP server's tsc output also imports shared desktop helpers. Resolve
// Electron there to the same Node host used by the bundled business worker.
// This package lives only under dist/server; dist/main still uses real Electron.
const path = require('node:path');
const os = require('node:os');
process.env.CYRENE_APP_ROOT ||= path.resolve(__dirname, '..', '..', '..', '..');
process.env.CYRENE_DATA_DIR ||= path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'cyrene-agent');
module.exports = require('../../server/core/platform.js');
