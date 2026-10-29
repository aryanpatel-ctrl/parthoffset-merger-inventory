/**
 * Kept for the modules that still import `config/constants`: the one source is core/config/constants.js
 * (this file used to be a stale copy; its keys were a subset with the same values).
 * One difference kept from that copy: its page-size cap (utils/pagination.js) is 20,000 rows.
 */
const core = require('../core/config/constants');

module.exports = {
  ...core,
  PAGINATION: {
    ...core.PAGINATION,
    MAX_LIMIT: 20000,
  },
};
