// Registered-business programme: master switch, special discount, pay-on-delivery guard
const test = require('node:test'); const assert = require('node:assert/strict');
const { fakeRes, chain } = require('../express/helpers');
const { BusinessConfig, BusinessCustomer, BusinessLead } = require('../../src/models/KoyambeduBusiness');
const svc = require('../../src/services/businessService');
const ctrl = require('../../src/controllers/koyambeduBusinessController');

test('BZ-01 discount: percent with cap + min order + clamp after coupon; flat; none', () => {
  const p = { discountType: 'percent', discountValue: 10, maxDiscount: 100, minOrderValue: 500 };
  assert.equal(svc.computeDiscount(p, 400), 0);                       // below minimum
  assert.equal(svc.computeDiscount(p, 600), 60);
  assert.equal(svc.computeDiscount(p, 5000), 100);                    // capped
  assert.equal(svc.computeDiscount({ discountType: 'flat', discountValue: 200 }, 150), 150);   // never above subtotal
  assert.equal(svc.computeDiscount({ discountType: 'flat', discountValue: 200 }, 1000, 900), 100);   // only what's left after coupon
  assert.equal(svc.computeDiscount({ discountType: 'none', discountValue: 50 }, 1000), 0);
  assert.equal(svc.computeDiscount(null, 1000), 0);
});
test('BZ-02 pay on delivery: only when enabled, and within the per-order limit', () => {
  assert.equal(svc.podAllowed(null, 100), false);
  assert.equal(svc.podAllowed({ payOnDelivery: false }, 100), false);
  assert.equal(svc.podAllowed({ payOnDelivery: true, podMaxOrderValue: 0 }, 99999), true);
  assert.equal(svc.podAllowed({ payOnDelivery: true, podMaxOrderValue: 5000 }, 5001), false);
  assert.equal(svc.podAllowed({ payOnDelivery: true, podMaxOrderValue: 5000 }, 5000), true);
});
test('BZ-03 master switch OFF → nobody gets business treatment', async () => {
  BusinessConfig.findOne = () => chain({ enabled: false });
  BusinessCustomer.findOne = () => chain({ phone: '9876543210', payOnDelivery: true, isActive: true });
  assert.equal(await svc.resolveForUser({ phone: '+91 98765 43210' }), null);
  BusinessConfig.findOne = () => chain({ enabled: true });
  assert.equal((await svc.resolveForUser({ phone: '+91 98765 43210' })).payOnDelivery, true);   // phone matched on last 10 digits
  assert.equal(await svc.resolveForUser(null), null);
});
test('BZ-04 enquiry: closed when master is off; validates; stores normalised phone when on', async () => {
  BusinessConfig.findOne = () => chain({ enabled: false });
  let r = fakeRes(); await ctrl.submitEnquiry({ body: {}, ip: '1.1.1.1' }, r); assert.equal(r.statusCode, 404);
  BusinessConfig.findOne = () => chain({ enabled: true });
  r = fakeRes(); await ctrl.submitEnquiry({ body: { contactName: 'A', businessName: 'B', phone: '123' }, ip: '1.1.1.2' }, r); assert.equal(r.statusCode, 400);
  let saved; BusinessLead.create = async (d) => (saved = { ...d, businessName: d.businessName });
  r = fakeRes(); await ctrl.submitEnquiry({ body: { contactName: 'A', businessName: 'B Hotel', phone: '+91 98765-43210' }, ip: '1.1.1.3' }, r);
  assert.equal(r.statusCode, 201); assert.equal(saved.phone, '9876543210');
});
test('BZ-05 admin add: duplicate phone rejected; percent clamped to 100', async () => {
  BusinessCustomer.exists = async () => ({ _id: 1 });
  let r = fakeRes(); await ctrl.adminAddCustomer({ body: { phone: '9876543210' }, user: {} }, r); assert.equal(r.statusCode, 409);
  BusinessCustomer.exists = async () => null; let doc; BusinessCustomer.create = async (d) => (doc = d);
  r = fakeRes(); await ctrl.adminAddCustomer({ body: { phone: '9876543210', discountType: 'percent', discountValue: 500, payOnDelivery: true }, user: {} }, r);
  assert.equal(r.statusCode, 201); assert.equal(doc.discountValue, 100); assert.equal(doc.payOnDelivery, true);
});
