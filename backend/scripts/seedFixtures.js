/**
 * The masters a fresh inventory system starts from, shared by the local test system (demo-server.js) and the
 * live test database (seed-live-test.js):
 *   - a Super Admin role and two users (store / buyer and approver), one password
 *   - three GST-registered suppliers (one in Gujarat, two in Maharashtra for IGST); two carry the owner's own
 *     addresses, so supplier links and e-mails can be tried without reaching a real supplier
 *   - four bins (the Quarantine bin is made by the GRN posting itself when it is first needed)
 *   - paper and ink masters
 *   - two Job Cards with their paper (JC-0101: 1,000 sheets, JC-0102: 500 sheets of Art Card 300 GSM ITC 23x36),
 *     so "Create Material Requisition" on Job Card Scheduling works at once
 *   - optional opening stock through the stock ledger (the test system only; the live test database starts empty
 *     and its first stock comes from a GRN)
 * Requires the app's models to be registered (require('../app') first) and an open mongoose connection.
 */
const bcrypt = require('bcrypt');

const day = (n) => new Date(Date.now() + n * 864e5);

const seedFixtures = async ({ password, openingStock = false } = {}) => {
  const { User, Role } = require('../core/models');
  const Supplier = require('../modules/master/models/supplier.model');
  const Paper = require('../modules/master/models/paper.model');
  const InkAndChemical = require('../modules/master/models/inkAndChemical.model');
  const InventoryLocation = require('../modules/inventory/models/inventoryLocation.model');
  const JobSheetPreparation = require('../modules/production/models/jobSheetPreparation.model');
  const { JobCardGenerate } = require('../modules/process_approval/models');
  const { postStockMovement } = require('../modules/inventory/services/stockLedger.service');
  const withTransaction = require('../core/utils/withTransaction');

  const role = await Role.create({ roleId: 1, roleName: 'Super Admin', permissions: [], status: 1 });
  const hash = await bcrypt.hash(password, 10);
  // isFirstLogin false: the demo logins work at once (users made on the Users page still change their password first)
  const store = await User.create({ name: 'Ravi (Store & Buying)', email: 'store@demo.local', userName: 'store', password: hash, roles: [role._id], status: 1, tokenVersion: 1, isFirstLogin: false });
  await User.create({ name: 'Meena (Approver)', email: 'approver@demo.local', userName: 'approver', password: hash, roles: [role._id], status: 1, tokenVersion: 1, isFirstLogin: false });

  // GST-registered, with the item types they sell (the RFQ form lists only suppliers of the MR's item types).
  // Gujarat = our state (CGST + SGST), Maharashtra = other state (IGST)
  const IN = { name: 'India', iso2: 'IN' };
  const GJ = { name: 'Gujarat', iso2: 'GJ' };
  const MH = { name: 'Maharashtra', iso2: 'MH' };
  // Supplier ID is required (PARS0001 …, the team's format)
  let supplierNo = 0;
  const supplier = (fields) => {
    supplierNo += 1;
    return Supplier.create({ supplierCode: `PARS${String(supplierNo).padStart(4, '0')}`, gstRegistrationType: 'registered', country: IN, paymentTerms: 'Net 30 days', status: 1, ...fields });
  };
  await supplier({ supplierName: 'Shree Paper Mart', email: 'patelaryan8044@gmail.com', concernPersonEmail: 'patelaryan8044@gmail.com', phoneNo: '9876543210', concernPersonName: 'Mahesh Shah', gstNo: '24AABCS1429B1ZB', state: GJ, itemTypes: ['paper', 'packing', 'other'] });
  await supplier({ supplierName: 'Om Inks & Chemicals', email: 'sales@ominks.example', phoneNo: '9822001100', concernPersonName: 'Sunil Patil', gstNo: '27AAACO5678K1Z3', state: MH, itemTypes: ['ink', 'films', 'other'] });
  await supplier({ supplierName: 'Aryan Test Supplier', email: 'patelaryan2707@gmail.com', concernPersonEmail: 'patelaryan2707@gmail.com', concernPersonName: 'Aryan Patel', phoneNo: '9800000001', gstNo: '27AABCA1234D1Z5', state: MH, itemTypes: ['paper', 'ink', 'films', 'packing', 'other'] });

  const bin = (warehouse, zone, rack, locationCode, locationType) => InventoryLocation.create({
    warehouse, zone, rack, locationCode, fullName: `${warehouse} - ${zone} - ${rack}`, locationType, isActive: true, status: 1,
  });
  const main = await bin('Main Store', 'A', '1', 'MAIN-A1', 'warehouse');
  await bin('Main Store', 'B', '1', 'MAIN-B1', 'warehouse');
  await bin('Press Side', 'P', '1', 'PRESS-1', 'warehouse');
  await bin('Receiving Dock', 'D', '1', 'DOCK-1', 'receiving');

  const paper = await Paper.create({ quality: 'Art Card', gsm: 300, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', purchaseUoms: [{ uom: 'Ream', conversionFactor: 100 }], hsnCode: '4810', status: 1 }).catch((e) => { console.warn('paper master not seeded:', e.message); return null; });
  await InkAndChemical.create({ materialName: 'Process Black', unitSymbol: 'Kg', stockUom: 'Kg', hsnCode: '3215', status: 1 }).catch((e) => console.warn('ink master not seeded:', e.message));

  // Two Job Cards with their paper (the factory raises an MR from a Job Card; the MR takes the paper from it)
  for (const [no, sheets] of [['JC-0101', 1000], ['JC-0102', 500]]) {
    // eslint-disable-next-line no-await-in-loop
    const sheet = await JobSheetPreparation.create({ jobCardNo: no, status: 1 });
    // eslint-disable-next-line no-await-in-loop
    await JobCardGenerate.create({
      jobCardNo: sheet._id, status: 1, jobCardStatus: 'pending',
      quality: 'Art Card', gsm: 300, mill: 'ITC', sheetSize: '23x36', totalSheet: sheets,
    });
  }

  // Opening stock through the ledger, so stock pages, the ledger and the ledger check agree
  if (openingStock) {
    const opening = (itemName, itemType, qty, rate, unit, batchNumber, extra = {}) => withTransaction((session) => postStockMovement({
      itemType, itemName, location: main._id, batchNumber, unit, qty, rate, transactionType: 'opening', referenceType: 'Opening', referenceNumber: 'Opening stock',
      idempotencyKey: `demo-opening:${itemName}:${batchNumber}`, userId: store._id, remarks: 'Opening stock (test system)', ...extra,
    }, session));
    await opening('Process Black', 'ink', 25, 450, 'Kg', 'INK-2401', { expiryDate: day(200) });
    await opening('Kraft paper', 'other', 120, 42, 'Kg', 'KP-01');
    await opening('Binding glue', 'other', 18, 160, 'Kg', 'GL-07');
    // The paper's stock name as every receipt writes it (Quality - GSM - Mill), so the item has one name everywhere
    if (paper) await opening(`${paper.quality} - ${paper.gsm} GSM - ${paper.mill}`, 'paper', 2000, 6.5, 'Sheets', 'AC-300-01', { item: paper._id, itemModel: 'Paper' });
  }
};

/**
 * One user may approve their own PO (on), or someone else must (off: the roles round). Own MR / quotation review / QC /
 * adjustment are role rights since 2026-10-25 ("Approve own MR" etc.): the seeded Super Admin users hold them all.
 */
const setSelfApproval = async (allowed) => {
  const InventorySettings = require('mongoose').model('InventorySettings');
  for (const settingKey of ['po_allow_self_approval']) {
    // eslint-disable-next-line no-await-in-loop
    await InventorySettings.updateOne({ settingKey }, { $set: { settingKey, settingValue: allowed, valueType: 'boolean', category: 'approval', status: 1 } }, { upsert: true });
  }
};

module.exports = { seedFixtures, setSelfApproval };
