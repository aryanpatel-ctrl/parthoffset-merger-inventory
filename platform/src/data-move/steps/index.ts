import { Step } from '../context';
import { orgStep, peopleStep } from './org-people';
import { itemsStep, suppliersStep } from './items-suppliers';
import { orderMastersSteps } from './order-masters';
import { orderFlowSteps } from './order-flow';
import { processStepsSteps } from './process-steps';
import { inventorySteps } from './inventory';
import { stockSteps, numberingSteps } from './stock';
import { dispatchSteps } from './dispatch';

/**
 * The object types, in the order they are written: each one's references are written before it (an MR names its
 * Job Card, a dispatch its orders). The number ranges come last, from every number moved.
 */
export const STEPS: Step[] = [
  orgStep, peopleStep, itemsStep, suppliersStep,
  ...orderMastersSteps, ...orderFlowSteps, ...processStepsSteps,
  ...inventorySteps, ...stockSteps, ...dispatchSteps,
  ...numberingSteps,
];

/** Every collection of the current app the move reads */
export const SOURCE_COLLECTIONS = [
  'users', 'roles', 'departments', 'designations', 'inventorylocations', 'inventorysettings', 'counters', 'auditlogs',
  'paper', 'inkandchemicals', 'suppliers', 'vendors',
  'categories', 'papertypes', 'ordermodes', 'clients', 'products', 'coatings', 'laminations', 'bindings', 'pestings', 'machines', 'offsetdies', 'embossblocks', 'foilsblocks',
  'orderreceiveds', 'salesorderbookings', 'artworks', 'jobsheetpreparations', 'jobcardgenerates', 'printingplates', 'coatingplates', 'diedrawings', 'foils', 'embosses',
  'dispatches', 'shippinglabels',
  'materialrequisitions', 'vendorrfqs', 'vendorquotes', 'quotationreviews', 'purchaseorders', 'grns', 'purchasereturns', 'debitnotes',
  'stockadjustments', 'inventoryaudits', 'inventorystocks', 'inventorytransactions', 'materialissues', 'stocktransfers', 'itemreorderrules', 'gateentries',
];
