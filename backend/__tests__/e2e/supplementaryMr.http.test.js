/**
 * Supplementary MR (found in the live test): the Job Card's lines come from one server builder (paper named and
 * linked like every receipt, so it meets the same stock), and a supplementary MR asks only the extra quantity.
 * Wastage is extra on purpose (outside the Job Card's sheet limit); "other" counts toward it.
 */
const db = require('../helpers/db');
const { api, makeUser } = require('../helpers/http');
const Paper = require('../../modules/master/models/paper.model');
const JobSheetPreparation = require('../../modules/production/models/jobSheetPreparation.model');
const { JobCardGenerate } = require('../../modules/process_approval/models');

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const idOf = (v) => String(v?._id || v);
let A; let paper; let jobCard;

beforeAll(async () => {
  A = api(await makeUser({ name: 'Store', superAdmin: true }));
  paper = await Paper.create({ quality: 'Art Card', gsm: 300, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', status: 1 });
  const sheet = await JobSheetPreparation.create({ jobCardNo: 'JC-SUPP-1', status: 1 });
  jobCard = await JobCardGenerate.create({ jobCardNo: sheet._id, status: 1, jobCardStatus: 'pending', quality: 'Art Card', gsm: 300, mill: 'ITC', sheetSize: '23x36', totalSheet: 1000 });
});

test('the Job Card lines name and link the paper like every receipt', async () => {
  const lines = await A.ok.get(`/inventory/material-requisition/job-card-lines/${jobCard._id}`);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({ itemType: 'paper', itemName: 'Art Card - 300 GSM - ITC', quantity: 1000, unit: 'Sheets' });
  expect(idOf(lines[0].item)).toBe(idOf(paper));
});

test('main MR from the Job Card, then a supplementary MR for only the extra sheets', async () => {
  const main = await A.ok.post(`/inventory/material-requisition/simple-from-job-card/${jobCard._id}`, {});
  expect(main.items[0]).toMatchObject({ itemName: 'Art Card - 300 GSM - ITC', quantity: 1000 });
  const lines = await A.ok.get(`/inventory/material-requisition/job-card-lines/${jobCard._id}`);
  const extra = (quantity) => [{ ...lines[0], quantity }];

  // "Other" counts toward the Job Card's 1,000 sheets, which the main MR already asks: refused
  const other = await A.post('/inventory/material-requisition', { jobCard: idOf(jobCard), mrType: 'supplementary', supplementaryReason: { category: 'other', text: 'More sheets for a second run' }, requiredDate: day(5), requestingDepartment: 'production', items: extra(150) });
  expect(other.status).toBe(400);
  expect(other.body.message).toMatch(/needs 1,000 sheets/);

  // Wastage is extra on purpose: 150 sheets, linked to the main MR, same paper item as the stock
  const supp = await A.ok.post('/inventory/material-requisition', { jobCard: idOf(jobCard), mrType: 'supplementary', supplementaryReason: { category: 'wastage', text: '150 sheets spoiled in make-ready' }, requiredDate: day(5), requestingDepartment: 'production', items: extra(150) });
  expect(supp.mrType).toBe('supplementary');
  expect(idOf(supp.parentRequisition)).toBe(idOf(main));
  expect(supp.items).toHaveLength(1);
  expect(supp.items[0]).toMatchObject({ itemName: 'Art Card - 300 GSM - ITC', quantity: 150 });
  expect(idOf(supp.items[0].item)).toBe(idOf(paper));

  // A second main MR for the same Job Card stays refused
  const second = await A.post(`/inventory/material-requisition/simple-from-job-card/${jobCard._id}`, {});
  expect(second.status).toBe(409);
});
