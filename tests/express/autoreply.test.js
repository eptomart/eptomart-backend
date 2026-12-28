const test = require('node:test');
const assert = require('node:assert/strict');
const { pickReply } = require('../../src/services/whatsappAutoReply');
const base = { enabled: true, greeting: 'Hi', awayEnabled: true, awayText: 'Away', openHour: 8, closeHour: 21 };
test('AR-01 greeting during hours, away message outside, nothing when off', () => {
  assert.equal(pickReply(base, 10), 'Hi');
  assert.equal(pickReply(base, 23), 'Away');
  assert.equal(pickReply(base, 3), 'Away');
  assert.equal(pickReply({ ...base, awayEnabled: false }, 3), 'Hi');
  assert.equal(pickReply({ ...base, enabled: false }, 10), null);
});
