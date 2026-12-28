// Automatic reply to a customer's inbound WhatsApp message (free text — valid inside Meta's 24-hour window).
const { Settings, ReplyLog } = require('../models/WhatsAppAutoReply');

const istHour = (d = new Date()) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false }).format(d)) % 24;
const getSettings = async () => (await Settings.findOneAndUpdate({ key: 'main' }, { $setOnInsert: { key: 'main' } }, { upsert: true, new: true }));

// Which text (if any) should this message get right now?
function pickReply(s, hour) {
  if (!s?.enabled) return null;
  const open = s.openHour <= hour && hour < s.closeHour;
  if (s.awayEnabled && !open && s.awayText?.trim()) return s.awayText.trim();
  return s.greeting?.trim() || null;
}

/** Call once for a NEW inbound message. Never throws. */
async function maybeAutoReply(from, send) {
  try {
    const s = await getSettings();
    const text = pickReply(s, istHour());
    if (!text) return false;
    const since = new Date(Date.now() - s.cooldownHours * 3600 * 1000);
    if (await ReplyLog.exists({ from, at: { $gte: since } })) return false;
    await ReplyLog.create({ from });
    const r = await send(from, text);
    return !!r?.success;
  } catch (e) { console.warn('[WhatsApp auto-reply]', e.message); return false; }
}

module.exports = { getSettings, pickReply, maybeAutoReply, istHour };
