// uuid v13 ships ESM only, which Jest's CommonJS loader cannot require; the app only uses v4
const { randomUUID } = require('crypto');
module.exports = { v4: randomUUID, randomUUID };
