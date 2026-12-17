const svc = require('../services/expressActivityService');
const ExpressActivity = require('../models/ExpressActivity');
const isId = (v) => /^[a-f\d]{24}$/i.test(String(v || ''));
const TRACKABLE = ['page_view', 'product_view', 'search', 'checkout_view'];

// POST /express/activity (customer) — page / product views, searches, checkout opened
exports.track = async (req, res) => {
  try {
    const b = req.body || {};
    if (!TRACKABLE.includes(b.type)) return res.json({ success: false });
    const ua = req.headers['user-agent'] || '';
    await ExpressActivity.create({ user: req.user._id, type: b.type, store: isId(b.storeId) ? b.storeId : null, product: isId(b.productId) ? b.productId : undefined,
      name: String(b.name || '').slice(0, 120) || undefined, query: String(b.query || '').slice(0, 120) || undefined, page: String(b.page || '').slice(0, 200) || undefined,
      device: /mobile|android|iphone/i.test(ua) ? 'mobile' : /ipad|tablet/i.test(ua) ? 'tablet' : 'desktop', sessionId: String(req.headers['x-session-id'] || '').slice(0, 60) || undefined });
    res.json({ success: true });
  } catch { res.json({ success: false }); }   // never surface analytics failures
};
exports.adminUsers = async (req, res) => { try { res.json({ success: true, ...(await svc.users(req.query)) }); } catch (e) { console.error('[expressActivity.users]', e); res.status(500).json({ success: false, message: 'Could not load activity' }); } };
exports.adminFeed  = async (req, res) => { try { res.json({ success: true, ...(await svc.feed(req.query)) }); } catch (e) { console.error('[expressActivity.feed]', e); res.status(500).json({ success: false, message: 'Could not load activity' }); } };
