const test = require('node:test'); const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const { fakeRes, chain } = require('../express/helpers');
const M = require('../../src/models/KoyambeduProcurementManager');
const c = require('../../src/controllers/koyambeduProcurementPortalController');

test('PP-01 create returns credentials once; duplicate user id and short password rejected', async () => {
  M.exists = async () => null; M.create = async (d) => ({ _id: 'm1', ...d, isActive: true });
  let r = fakeRes(); await c.adminCreate({ user: { _id: 'u' }, body: { name: 'Ravi', username: 'Ravi Proc', password: 'secret12' } }, r);
  assert.equal(r.statusCode, 201); assert.equal(r.body.credentials.username, 'raviproc'); assert.equal(r.body.credentials.password, 'secret12'); assert.equal(r.body.credentials.loginPath, '/procurement/login');
  r = fakeRes(); await c.adminCreate({ user: { _id: 'u' }, body: { name: 'R', username: 'ravi', password: '123' } }, r); assert.equal(r.statusCode, 400);
  M.exists = async () => ({ _id: 1 }); r = fakeRes(); await c.adminCreate({ user: { _id: 'u' }, body: { name: 'R', username: 'ravi' } }, r); assert.equal(r.statusCode, 409);
});
test('PP-02 login: wrong password / disabled account refused; good login returns a typed token', async () => {
  const mk = (over) => ({ _id: 'm1', name: 'Ravi', username: 'ravi', isActive: true, matchPassword: async (p) => p === 'right', ...over });
  M.findOne = () => chain(mk()); M.updateOne = async () => ({});
  let r = fakeRes(); await c.login({ body: { username: 'ravi', password: 'bad' } }, r); assert.equal(r.statusCode, 401);
  M.findOne = () => chain(mk({ isActive: false })); r = fakeRes(); await c.login({ body: { username: 'ravi', password: 'right' } }, r); assert.equal(r.statusCode, 403);
  M.findOne = () => chain(mk()); r = fakeRes(); await c.login({ body: { username: 'ravi', password: 'right' } }, r);
  assert.equal(jwt.verify(r.body.token, process.env.JWT_SECRET).type, 'kbdProcurement');
});
test('PP-03 guard: other token types rejected; manager gets a non-admin user shape', async () => {
  const run = async (token) => { const req = { headers: { authorization: `Bearer ${token}` } }; const res = fakeRes(); let nexted = false; await c.protectProcurementManager(req, res, () => { nexted = true; }); return { req, res, nexted }; };
  let o = await run(jwt.sign({ id: 'x' }, process.env.JWT_SECRET)); assert.equal(o.nexted, false); assert.equal(o.res.statusCode, 401);
  M.findById = async () => ({ _id: 'm1', name: 'Ravi', username: 'ravi', isActive: true });
  o = await run(jwt.sign({ id: 'm1', type: 'kbdProcurement' }, process.env.JWT_SECRET));
  assert.equal(o.nexted, true); assert.equal(o.req.user.role, 'procurementManager');
  M.findById = async () => ({ _id: 'm1', isActive: false }); o = await run(jwt.sign({ id: 'm1', type: 'kbdProcurement' }, process.env.JWT_SECRET)); assert.equal(o.nexted, false);
});
