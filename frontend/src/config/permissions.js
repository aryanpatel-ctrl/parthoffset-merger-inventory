/**
 * The screens' older right names and the server's right codes they stand for (UserContext reads them): a screen's
 * route may still name a right in lower case or another spelling.
 */
export const FRONTEND_PERMISSION_MAP = {
  // Order Received uses lowercase in frontend routes
  'orderreceivedreport_read': 'orderReceived_read',
  'orderreceivedreport_create': 'orderReceived_create',
  'orderreceivedreport_update': 'orderReceived_update',
  'orderreceivedreport_delete': 'orderReceived_delete',

  // Job Card Scheduling uses lowercase
  'jobcardgenerate_read': 'jobCard_read',
  'jobcardgenerate_create': 'jobCard_create',
  'jobcardgenerate_update': 'jobCard_update',
  'jobcardgenerate_delete': 'jobCard_delete',

  // Job Card Stock permissions
  'jobcardgenerate_stock_read': 'jobcardgenerate_stock_read',
  'jobcardgenerate_stock_create': 'jobcardgenerate_stock_create',
  'jobcardgenerate_stock_update': 'jobcardgenerate_stock_update',
  'jobcardgenerate_stock_delete': 'jobcardgenerate_stock_delete',

  // Delete Logs uses lowercase
  'deletelogs_read': 'deleteLogs_read',
  'deletelogs_create': 'deleteLogs_create',
  'deletelogs_update': 'deleteLogs_update',
  'deletelogs_delete': 'deleteLogs_delete',

  // Paper Type variants
  'Papertype': 'paperType_read',
  'papertype': 'paperType_read',
  'paper_type': 'paperType_read',
  'papertype_read': 'paperType_read',
  'papertype_create': 'paperType_create',
  'papertype_update': 'paperType_update',
  'papertype_delete': 'paperType_delete',
  'paper_type_read': 'paperType_read',
  'paper_type_create': 'paperType_create',
  'paper_type_update': 'paperType_update',
  'paper_type_delete': 'paperType_delete',
};

export default { FRONTEND_PERMISSION_MAP };
