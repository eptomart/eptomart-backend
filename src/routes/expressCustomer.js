// ============================================
// EPTOMART EXPRESS — Customer Routes (Phase 2)
// Mounted at /api/express. Store lookup + catalogue are public (no login
// needed to browse); cart requires login, same as every other vertical's
// cart. Kept entirely separate from /api/express/admin.
// ============================================
const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/expressCustomerController');
const { protect, optionalAuth } = require('../middleware/auth');

// Page-view beacon: the generic API tracker runs before auth (so it never
// knows WHO the visitor is) and only sees API GETs. The Express pages call
// this so visits are recorded per screen, tied to the logged-in user.
router.post('/visit', optionalAuth, ctrl.trackVisit);

router.get ('/status',                     ctrl.getStatus);
router.get ('/banners',                    ctrl.getActiveBanners);
router.post('/nearest-store',              ctrl.findNearestStore);
router.get ('/active-stores',              ctrl.listActiveStores);
router.get ('/stores/:storeId/eta',        ctrl.getStoreEta);
router.get ('/stores/:storeId/catalogue',  ctrl.getCatalogue);
router.get ('/stores/:storeId/online-catalogue', ctrl.getOnlineCatalogue);
router.get ('/stores/:storeId/online-catalogue/:productId', ctrl.getOnlineCatalogueItem);

router.get   ('/cart',       protect, ctrl.getCart);
router.post  ('/cart',       protect, ctrl.addToCart);
router.put   ('/cart',       protect, ctrl.updateCartItem);
router.delete('/cart/clear', protect, ctrl.clearCart);

router.post('/quote',                       protect, ctrl.getQuote);
router.post('/orders/create-razorpay',      protect, ctrl.createRazorpayOrder);
router.post('/orders/verify-payment',       protect, ctrl.verifyPayment);
router.post('/orders/:orderId/sync-payment', protect, ctrl.syncPayment);
// Server-to-server webhook — no auth middleware (Razorpay calls this
// directly); authenticity is verified inside via the raw-body HMAC check
// against RAZORPAY_WEBHOOK_SECRET. The matching express.raw() body-parser
// override for this exact path is mounted in server.js, ahead of the
// global express.json() middleware.
router.post('/webhooks/razorpay',           ctrl.expressRazorpayWebhook);
router.get ('/my-orders',                   protect, ctrl.getMyOrders);
router.get ('/my-orders/:orderId',          protect, ctrl.getMyOrder);
router.post('/orders/:orderId/cancel',      protect, ctrl.cancelMyOrder);
router.get ('/wallet',                      protect, ctrl.getMyWallet);
router.get ('/orders/:orderId/invoice',     protect, ctrl.getInvoice);
router.patch('/orders/:orderId/refund-preference', protect, ctrl.setRefundPreference);
router.post ('/orders/:orderId/refund-to-source',  protect, ctrl.requestRefundToSource);

module.exports = router;
