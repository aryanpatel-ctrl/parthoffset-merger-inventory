/**
 * HTTP harness: the real Express app (routes, validators, permission checks, error handling) against the
 * in-memory database, with users made for the test and signed tokens.
 *
 *   const { api, makeUser } = require('../helpers/http');
 *   const buyer = await makeUser({ superAdmin: true });
 *   const res = await api(buyer).post('/inventory/purchase-order', body);   // → { status, body }
 *   const po = await api(buyer).ok.post(...);                               // asserts status true, returns body.data
 */
const request = require('supertest');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const app = require('../../app');
const { User, Role } = require('../../core/models');

/**
 * One server for the whole test file, listening on 127.0.0.1 only. supertest's own way (request(app)) opens a
 * new server on a random port for every request and then connects to 127.0.0.1 on that port; when another
 * program on the machine already listens on 127.0.0.1 at that port number, the request reaches that program
 * instead (seen as a 401 "auth required" or "socket hang up" now and then). Unref'd: it never keeps the run open.
 */
const server = app.listen(0, '127.0.0.1');
server.unref();
const listening = new Promise((resolve) => (server.listening ? resolve() : server.once('listening', resolve)));

let seq = 0;

/**
 * A user with one role. superAdmin: a "Super Admin" role (bypasses permission checks);
 * permissions: the exact permission keys of a limited role.
 */
const makeUser = async ({ name = 'Tester', superAdmin = false, permissions = [] } = {}) => {
  seq += 1;
  const role = await Role.create({ roleId: 1000 + seq + Math.floor(Math.random() * 1e6), roleName: superAdmin ? `Super Admin ${seq}` : `Role ${seq}`, permissions, status: 1 });
  // isFirstLogin false: an existing employee who already chose a password (the team's first-login password change, since
  // the merge, would otherwise answer every login with 'change your password first')
  const user = await User.create({ name: `${name} ${seq}`, email: `${name.toLowerCase()}${seq}@test.local`, userName: `${name.toLowerCase()}${seq}`, password: 'x', roles: [role._id], status: 1, tokenVersion: 1, isFirstLogin: false });
  const token = jwt.sign({ id: String(user._id), tokenVersion: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
  return { _id: user._id, id: String(user._id), user, role, token };
};

const send = async (makeReq) => {
  await listening;
  const res = await makeReq();
  return { status: res.status, body: res.body, text: res.text, headers: res.headers };
};

/**
 * Mode of transport is a required field of a PO (user rule 2026-10-23: a PO is never sent with a required field
 * empty). Tests that are not about it act as the buyer who fills it before submitting / sending: it is set on the
 * PO (only when empty) right before those calls. api(who, { fillPoTransport: false }) leaves it as it is.
 */
const PO_SEND = /^\/inventory\/purchase-order\/([0-9a-f]{24})\/(submit|send-to-vendor)$/;
const fillPoTransport = async (path) => {
  const m = PO_SEND.exec(path);
  if (!m) return;
  await mongoose.connection.collection('purchaseorders').updateOne(
    { _id: new mongoose.Types.ObjectId(m[1]), $or: [{ modeOfTransport: { $exists: false } }, { modeOfTransport: null }, { modeOfTransport: '' }] },
    { $set: { modeOfTransport: 'road' } }
  );
};

/** Requests as a user; paths are relative to /admin */
const api = (who, { fillPoTransport: fill = true } = {}) => {
  const auth = (r) => r.set('Authorization', `Bearer ${who.token}`).set('Accept', 'application/json');
  const call = {
    get: (path, query = {}) => send(() => auth(request(server).get(`/admin${path}`).query(query))),
    post: async (path, body = {}) => {
      if (fill) await fillPoTransport(path);
      return send(() => auth(request(server).post(`/admin${path}`).send(body)));
    },
    put: (path, body = {}) => send(() => auth(request(server).put(`/admin${path}`).send(body))),
    patch: (path, body = {}) => send(() => auth(request(server).patch(`/admin${path}`).send(body))),
    delete: (path, body = {}) => send(() => auth(request(server).delete(`/admin${path}`).send(body))),
  };
  // Same calls, but a non-2xx answer fails the test with the server's message
  const ok = {};
  Object.keys(call).forEach((m) => {
    ok[m] = async (...args) => {
      const { status, body, text, headers } = await call[m](...args);
      if (status >= 400 || body?.status === false) {
        // No message in the body: show the raw answer (which layer answered, e.g. a proxy or a guard)
        const raw = body?.message ? '' : ` raw=${JSON.stringify(String(text || '').slice(0, 300))} type=${headers?.['content-type'] || '-'}`;
        throw new Error(`${m.toUpperCase()} ${args[0]} → ${status}: ${body?.message || ''} ${JSON.stringify(body?.errors || body?.data?.errors || '')}${raw}`.trim());
      }
      return body?.data?.data !== undefined && body?.data?.pagination === undefined && body?.data?.data?._id ? body.data.data : body?.data;
    };
  });
  call.ok = ok;
  return call;
};

const oid = () => new mongoose.Types.ObjectId();

module.exports = { api, makeUser, oid, app, server };
