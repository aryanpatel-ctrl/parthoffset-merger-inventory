/**
 * Cancelling a Draft entry in Foils and Emboss (reported 2026-11-02: "cancelling an entry from the Draft stage displays an
 * error"). The list's Cancel on the Draft tab (PUT status 3 with the reason) and Delete of a draft both put the draft
 * back to pending; the services then wrote its audit entry through createDraftCancelAuditLog, which did not exist
 * (the team's code: called, never defined), so the request failed after the draft had already been reverted. Now:
 * the request succeeds and the cancel is in the audit log with its reason.
 */
const db = require('../helpers/db');
const { api, makeUser } = require('../helpers/http');
const { Foils, Emboss } = require('../../modules/process_approval/models');
const { AuditLog } = require('../../core/models');

beforeAll(db.connect);
afterAll(db.disconnect);
jest.setTimeout(5 * 60 * 1000);

let A;
beforeAll(async () => { A = api(await makeUser({ name: 'Designer', superAdmin: true })); });

const cases = [
  { module: 'Foils', path: '/foils', model: () => Foils, statusField: 'foilsStatus', linked: ['selectedFoilIds', 'secondaryFoilIds'] },
  { module: 'Emboss', path: '/emboss', model: () => Emboss, statusField: 'embossStatus', linked: ['selectedEmbossIds', 'secondaryEmbossIds'] },
];

describe.each(cases)('$module: a Draft entry cancelled', ({ module, path, model, statusField, linked }) => {
  const draft = async () => {
    const child = await model().create({ [statusField]: 'draft_child', status: 1 });
    const main = await model().create({ [statusField]: 'draft', status: 1, [linked[0]]: [child._id], [linked[1]]: [child._id] });
    return { main, child };
  };

  test('the Draft tab\'s Cancel (status 3 with the reason): succeeds, the draft is pending again, the cancel is audited', async () => {
    const { main, child } = await draft();
    const res = await A.put(`${path}/${main._id}`, { status: 3, editReasons: 'Wrong job card', cancelReason: 'Wrong job card' });
    expect(res.status).toBe(200);
    expect((await model().findById(main._id).lean())[statusField]).toBe('pending');
    expect((await model().findById(child._id).lean())[statusField]).toBe('pending');
    const log = await AuditLog.findOne({ moduleName: module, documentId: main._id, action: 'CANCEL' }).lean();
    expect(log).toBeTruthy();
    expect(log.reason).toBe('Wrong job card');
    expect(log.previousData[statusField]).toBe('draft');
    expect(log.newData[statusField]).toBe('pending');
  });

  test('Delete of a draft (with its reason): succeeds, pending again, audited', async () => {
    const { main } = await draft();
    const res = await A.delete(`${path}/${main._id}?reason=${encodeURIComponent('Not needed')}`);
    expect(res.status).toBe(200);
    expect((await model().findById(main._id).lean())[statusField]).toBe('pending');
    const log = await AuditLog.findOne({ moduleName: module, documentId: main._id, action: 'CANCEL' }).lean();
    expect(log?.reason).toBe('Not needed');
  });
});
