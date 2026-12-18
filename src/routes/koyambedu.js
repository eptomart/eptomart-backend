// ============================================
// KOYAMBEDU DAILY — Routes
// Base: /api/koyambedu
// ============================================
const express  = require('express');
const router   = express.Router();
const ctrl     = require('../controllers/koyambeduController');
const schedCtrl = require('../controllers/koyambeduScheduleController');
const devCtrl   = require('../controllers/koyambeduDevSettingsController');
const { protect, optionalAuth } = require('../middleware/auth');
const { uploadKoyambedu } = require('../config/cloudinary');
const { protectAdmin, protectSuperAdmin } = require('../middleware/adminAuth');
// Customer activity (super-admin "User Activity" tab). Cart changes are logged
// by watching the existing cart routes AFTER they respond — the cart / checkout
// controllers themselves are untouched.
const activityCtrl = require('../controllers/koyambeduActivityController');
const { cartTracker: trackCart } = require('../services/koyambeduActivityService');
// Inventory / Purchase / Wastage / Profit dashboard — self-contained router,
// mounted here so it rides on the existing /api/koyambedu base path without
// any server.js changes. See routes/koyambeduInventory.js.
const koyambeduInventoryRoutes = require('./koyambeduInventory');
// Combos / Flash Sale settings — self-contained router (see routes/koyambeduCombo.js),
// mounted the same way as koyambeduInventory above; combo PRODUCTS still go
// through the normal Koyambedu product routes further below (isCombo flag).
const koyambeduComboRoutes = require('./koyambeduCombo');
// Home tabs on/off switch, Bulk Harvest ad board, and News — self-contained
// routers, same pattern as koyambeduCombo above. None of these touch the
// existing Koyambedu Daily shop/cart/checkout routes below in any way.
const koyambeduHomeTabsRoutes    = require('./koyambeduHomeTabs');
const koyambeduBulkHarvestRoutes = require('./koyambeduBulkHarvest');
const koyambeduNewsRoutes        = require('./koyambeduNews');

// ── Seller guard middleware ──────────────────
const protectSeller = [protect, async (req, res, next) => {
  const KoyambeduSeller = require('../models/KoyambeduSeller');
  const seller = await KoyambeduSeller.findOne({ user: req.user._id });
  if (!seller) return res.status(403).json({ success: false, message: 'Koyambedu seller account required' });
  req.kbdSeller = seller;
  next();
}];

// ── SellerAdmin guard middleware ─────────────
const protectSellerAdmin = [protect, async (req, res, next) => {
  const KoyambeduSellerAdmin = require('../models/KoyambeduSellerAdmin');
  const sa = await KoyambeduSellerAdmin.findOne({ user: req.user._id });
  if (!sa) return res.status(403).json({ success: false, message: 'Koyambedu SellerAdmin account required' });
  if (sa.status !== 'approved') return res.status(403).json({ success: false, message: 'SellerAdmin account not yet approved' });
  req.kbdSellerAdmin = sa;
  next();
}];

// ══════════════════════════════════════════════
// INVENTORY / PURCHASE / WASTAGE / PROFIT DASHBOARD — Super Admin only
// ══════════════════════════════════════════════
router.use('/inventory', koyambeduInventoryRoutes);
// A88 super store (central inventory, landing cost, store bills) — Super Admin only
router.use('/a88', require('./a88'));

// ══════════════════════════════════════════════
// COMBOS / FLASH SALE — settings (Super Admin) + public status
// ══════════════════════════════════════════════
router.use('/combos', koyambeduComboRoutes);
router.use('/home-tabs', koyambeduHomeTabsRoutes);
router.use('/bulk-harvest', koyambeduBulkHarvestRoutes);
router.use('/news', koyambeduNewsRoutes);
router.use('/custom-bills', require('./koyambeduCustomBills'));

// ══════════════════════════════════════════════
// DEV SETTINGS — public read, superAdmin write
// ══════════════════════════════════════════════
// Public: checkout page reads this to decide whether to show test buttons
router.get('/dev-settings/payment-test-mode',               devCtrl.getPaymentTestModePublic);
// SuperAdmin: full status + audit log
router.get('/admin/dev-settings/payment-test-mode',         protectSuperAdmin, devCtrl.getPaymentTestModeAdmin);
// SuperAdmin: enable (body: { expiresIn: '30m'|'1h'|'2h'|'eod'|'never' })
router.put('/admin/dev-settings/payment-test-mode/enable',  protectSuperAdmin, devCtrl.enablePaymentTestMode);
// SuperAdmin: disable
router.put('/admin/dev-settings/payment-test-mode/disable', protectSuperAdmin, devCtrl.disablePaymentTestMode);

// Same-day delivery cutoff time + on/off gate
// Public: checkout page reads this instead of a hardcoded "9 AM"
router.get('/dev-settings/same-day-delivery',               devCtrl.getSameDayDeliveryPublic);
// SuperAdmin: full status
router.get('/admin/dev-settings/same-day-delivery',         protectSuperAdmin, devCtrl.getSameDayDeliveryAdmin);
// SuperAdmin: update — body: { enabled?: boolean, cutoffTime?: "HH:mm" }
router.put('/admin/dev-settings/same-day-delivery',         protectSuperAdmin, devCtrl.updateSameDayDelivery);

// Low weight order promo — surfaces an existing coupon on checkout below a weight threshold
// Public: checkout page reads this to decide whether to show the promo popup
router.get('/dev-settings/low-weight-promo',                 devCtrl.getLowWeightPromoPublic);
// SuperAdmin: full status
router.get('/admin/dev-settings/low-weight-promo',           protectSuperAdmin, devCtrl.getLowWeightPromoAdmin);
// SuperAdmin: update — body: { enabled?: boolean, couponCode?: string, thresholdKg?: number }
router.put('/admin/dev-settings/low-weight-promo',           protectSuperAdmin, devCtrl.updateLowWeightPromo);

// Normal-products minimum order value + platform fee discount (combo carts use
// their own independent minimum — see /combos/status and /combos/admin/settings/*)
// Public: checkout reads this to show the minimum + any discount messaging
router.get('/dev-settings/order-minimum',                    devCtrl.getOrderMinimumPublic);
// SuperAdmin: full status
router.get('/admin/dev-settings/order-minimum',              protectSuperAdmin, devCtrl.getOrderMinimumAdmin);
// SuperAdmin: update — body: { value?: number, platformFeeDiscount?: { enabled?, type?: 'flat'|'percent', value? } }
router.put('/admin/dev-settings/order-minimum',              protectSuperAdmin, devCtrl.updateOrderMinimum);
router.get('/admin/dev-settings/offers',                      protectSuperAdmin, devCtrl.getOffersAdmin);
router.put('/admin/dev-settings/offers',                      protectSuperAdmin, devCtrl.updateOffers);
router.get('/admin/dev-settings/fee-discount',                protectSuperAdmin, devCtrl.getFeeDiscountAdmin);
router.put('/admin/dev-settings/fee-discount',                protectSuperAdmin, devCtrl.updateFeeDiscount);
router.put('/admin/customers/:userId/fee-discount',           protectSuperAdmin, devCtrl.setCustomerFeeDiscount);

// ══════════════════════════════════════════════
// PUBLIC — no auth required
// ══════════════════════════════════════════════
router.get ('/categories',             ctrl.getCategories);
// Public, cached daily rate list for the SEO page /koyambedu-rates
router.get ('/public/welcome-offer',    require('../controllers/koyambeduRatesController').welcomeOffer);
router.get ('/public/rates',           require('../controllers/koyambeduRatesController').publicRates);
router.get ('/products',               ctrl.getProducts);
router.get ('/products/featured',      ctrl.getFeaturedProducts);
router.get ('/products/homepage',      ctrl.getHomepageProducts);
router.get ('/products/by-category',   ctrl.getProductsByCategory);
router.get ('/products/:productId',             ctrl.getProductDetail);
router.get ('/products/:productId/price-history', ctrl.getProductPriceHistory);
router.get ('/slots',                  ctrl.getDeliverySlots);

// ── Delivery Schedule (public: available slots for checkout) ──
router.get('/schedule/available',      optionalAuth, schedCtrl.getAvailableSlots);
router.get('/schedule/config',         schedCtrl.getPublicConfig);

// ══════════════════════════════════════════════
// DELIVERY CHECK — auth optional (returns weight-based charge if logged in)
// ══════════════════════════════════════════════
router.post('/check-delivery', optionalAuth, ctrl.checkDeliveryAvailability);

// ══════════════════════════════════════════════
// BUYER — auth required
// ══════════════════════════════════════════════
router.get   ('/cart',                      protect, ctrl.getCart);
router.post  ('/cart',                      protect, trackCart('set'), ctrl.updateCart);
router.delete('/cart/clear',               protect, trackCart('clear'), ctrl.clearCart);
// Named carts (several carts per customer, each optionally tagged to a saved address)
const cartsCtrl = require('../controllers/koyambeduCartsController');
router.get   ('/carts',                protect, cartsCtrl.listCarts);
router.post  ('/carts',                protect, cartsCtrl.createCart);
router.post  ('/carts/:id/switch',     protect, cartsCtrl.switchCart);
router.patch ('/carts/:id',            protect, cartsCtrl.updateCartMeta);
router.delete('/carts/:id',            protect, cartsCtrl.deleteCart);
router.post  ('/activity',                  protect, activityCtrl.track);

router.post  ('/orders',                    protect, ctrl.placeOrder);
router.post  ('/orders/create-razorpay',    protect, ctrl.createRazorpayOrder);
router.post  ('/orders/verify-payment',     protect, ctrl.verifyPayment);
// Server-to-server webhook — no auth middleware (Razorpay calls this directly);
// authenticity is verified inside via the RAZORPAY_WEBHOOK_SECRET HMAC signature.
router.post  ('/webhooks/razorpay',         ctrl.koyambeduRazorpayWebhook);
router.post  ('/admin/orders/:id/manual-verify-payment', protectAdmin, ctrl.adminManualVerifyPayment);
router.post  ('/admin/orders/create-manual', protectAdmin, ctrl.adminCreateManualOrder);
// "Add More Items" order amendment — add-only, increase-only, gated by same cutoff as checkout
router.get   ('/orders/:orderId/amend/eligibility', protect, ctrl.getAmendEligibility);
router.post  ('/orders/:orderId/amend/quote',       protect, ctrl.getAmendQuote);
router.post  ('/orders/:orderId/amend/checkout',    protect, ctrl.createAmendmentPayment);
router.post  ('/orders/:orderId/amend/verify',      protect, ctrl.verifyAmendmentPayment);

// Change delivery address after ordering — distance-based charge difference is collected/credited
router.get   ('/orders/:orderId/address/eligibility', protect, ctrl.getAddressChangeEligibility);
router.post  ('/orders/:orderId/address/quote',       protect, ctrl.quoteAddressChange);
router.post  ('/orders/:orderId/address/confirm',     protect, ctrl.confirmAddressChange);
router.post  ('/orders/:orderId/address/verify',      protect, ctrl.verifyAddressChange);
// DEV ONLY — guarded by ENABLE_TEST_PAYMENT_BUTTONS=true on the server; no-op in production
router.post  ('/orders/test-payment',       protect, ctrl.testPayment);
router.delete('/orders/:orderId/pending',   protect, ctrl.cancelPendingOrder);
router.get   ('/my-orders',                 protect, ctrl.getMyOrders);
router.get   ('/my-orders/:orderId',        protect, ctrl.getMyOrder);
router.post  ('/orders/:orderId/approve-revision', protect, ctrl.approveRevision);
router.post  ('/orders/:orderId/cancel',    protect, ctrl.cancelOrder);
router.get   ('/orders/:orderId/invoice',   protect, ctrl.getOrderInvoice);
// Super Admin — view/download any customer's invoice from the Order Summary page.
// Reuses the exact same PDF generator as the customer route above; only the
// buyer-ownership filter is skipped (flagged via req.koyambeduAdminInvoiceAccess).
router.get   ('/admin/orders/:orderId/invoice', protectSuperAdmin,
  (req, res, next) => { req.koyambeduAdminInvoiceAccess = true; next(); },
  ctrl.getOrderInvoice);
router.post  ('/orders/:orderId/delivery-ack', protect, ctrl.submitDeliveryAck);
router.post  ('/orders/:orderId/delivery-ack/close', protect, ctrl.confirmResolutionAndClose);
router.get   ('/orders/:orderId/timeline',  protect, ctrl.getOrderTimeline);
router.get   ('/orders/:orderId/calculation', protect, ctrl.getOrderCalculation);

// ══════════════════════════════════════════════
// WALLET — customer
// ══════════════════════════════════════════════
// Settings — public
router.get('/settings/last-update', ctrl.getLastProductUpdateTime);

router.get ('/wallet',                 protect, ctrl.getWallet);
router.post('/wallet/refund-request',  protect, ctrl.requestWalletRefund);

// ══════════════════════════════════════════════
// AI — translate & describe (any logged-in user)
// ══════════════════════════════════════════════
router.post('/ai/translate', protect, ctrl.aiTranslate);
router.post('/ai/describe',  protect, ctrl.aiDescribe);

// ══════════════════════════════════════════════
// IMAGE UPLOAD
// ══════════════════════════════════════════════
router.post('/upload-image', protect, uploadKoyambedu.single('image'), ctrl.uploadImage);

// ══════════════════════════════════════════════
// SELLER — requires KoyambeduSeller profile
// ══════════════════════════════════════════════
router.post ('/seller/register',                  protect, ctrl.sellerRegister);
router.get  ('/seller/profile',                   protectSeller, ctrl.getSellerProfile);
router.put  ('/seller/profile',                   protectSeller, ctrl.updateSellerProfile);

router.get  ('/seller/products',                  protectSeller, ctrl.getSellerProducts);
router.post ('/seller/products',                  protectSeller, ctrl.createSellerProduct);
router.put  ('/seller/products/:productId',       protectSeller, ctrl.updateSellerProduct);
router.patch('/seller/products/:productId/toggle',protectSeller, ctrl.toggleProductAvailability);
router.delete('/seller/products/:productId',      protectSeller, ctrl.deleteSellerProduct);

router.post ('/seller/categories',                protectSeller, ctrl.createSellerCategory);

router.get  ('/seller/orders',                    protectSeller, ctrl.getSellerOrders);
router.post ('/seller/orders/:orderId/confirm-stock',           protectSeller, ctrl.confirmStock);
router.post ('/seller/orders/:orderId/request-price-revision',  protectSeller, ctrl.requestPriceRevision);

// ══════════════════════════════════════════════
// SELLER ADMIN PORTAL
// ══════════════════════════════════════════════
router.get ('/seller-admin/profile',                             protectSellerAdmin, ctrl.sellerAdminGetProfile);
router.get ('/seller-admin/sellers',                             protectSellerAdmin, ctrl.sellerAdminGetSellers);
router.post('/seller-admin/sellers',                             protectSellerAdmin, ctrl.sellerAdminCreateSeller);
router.get ('/seller-admin/categories',                            protectSellerAdmin, ctrl.sellerAdminGetCategories);
router.post('/seller-admin/categories',                            protectSellerAdmin, ctrl.sellerAdminCreateCategory);
router.get  ('/seller-admin/sellers/:sellerId/products',            protectSellerAdmin, ctrl.sellerAdminGetProducts);
router.post ('/seller-admin/sellers/:sellerId/products',            protectSellerAdmin, ctrl.sellerAdminCreateProduct);
router.put  ('/seller-admin/sellers/:sellerId/products/:productId',        protectSellerAdmin, ctrl.sellerAdminUpdateProduct);
router.patch('/seller-admin/sellers/:sellerId/products/:productId/toggle', protectSellerAdmin, ctrl.sellerAdminToggleProduct);
router.patch('/seller-admin/sellers/:sellerId/edit-request',               protectSellerAdmin, ctrl.sellerAdminRequestEdit);
router.get  ('/seller-admin/orders',                                       protectSellerAdmin, ctrl.sellerAdminGetOrders);
router.get  ('/seller-admin/alerts',                                       protectSellerAdmin, ctrl.sellerAdminGetAlerts);
// router.patch('/seller-admin/orders/:orderId/status', ...) — REVOKED: SA no longer allowed to change order status
// ── SA item-level review actions ────────────────────────────────────────
router.patch('/seller-admin/orders/:orderId/items/:itemId/confirm',        protectSellerAdmin, ctrl.sellerAdminConfirmItem);
router.patch('/seller-admin/orders/:orderId/items/:itemId/decline',        protectSellerAdmin, ctrl.sellerAdminDeclineItem);
router.patch('/seller-admin/orders/:orderId/items/:itemId/reduce-qty',     protectSellerAdmin, ctrl.sellerAdminReduceItemQty);
router.patch('/seller-admin/orders/:orderId/items/:itemId/available',      protectSellerAdmin, ctrl.sellerAdminMarkItemAvailable);
router.post ('/seller-admin/orders/:orderId/submit-review',                protectSellerAdmin, ctrl.sellerAdminSubmitForApproval);
router.post ('/seller-admin/orders/:orderId/confirm-all',                  protectSellerAdmin, ctrl.sellerAdminConfirmAllItems);

// ══════════════════════════════════════════════
// ADMIN — admin or superAdmin
// ══════════════════════════════════════════════
router.get  ('/admin/dashboard',                  protectAdmin, ctrl.adminDashboard);
router.get  ('/admin/orders',                               protectAdmin,      ctrl.adminGetOrders);
router.get  ('/admin/orders/print-list',                    protectAdmin,      ctrl.getOrdersForPrinting); // Thermal-printer tab — separate from adminGetOrders above, does not affect it
router.get  ('/admin/orders/fulfillment',                   protectAdmin,      ctrl.adminFulfillmentList); // Fulfillment tab — separate from adminGetOrders above, does not affect it
router.get  ('/admin/customers/glance',                     protectAdmin,      ctrl.adminCustomerGlance); // Quick-glance customer profile (order count, approx spend) — read-only, separate from adminGetOrders
router.get  ('/admin/orders/fulfillment/export',            protectAdmin,      ctrl.adminExportFulfillment);
router.get  ('/admin/orders/fulfillment/:id',                protectAdmin,      ctrl.adminFulfillmentOrderDetail);
router.patch('/admin/orders/:id/fulfilled-by',              protectAdmin,      ctrl.adminSetFulfilledBy);
router.post ('/admin/orders/:orderId/packing/mark-printed', protectAdmin,      ctrl.markItemsPrinted);
router.post ('/admin/orders/:orderId/packing/reset',        protectAdmin,      ctrl.resetPackingProgress);
router.get  ('/admin/orders/pending-approval',              protectSuperAdmin, ctrl.adminGetPendingApprovalOrders);
router.get  ('/admin/orders/:orderId/wallet-history',       protectSuperAdmin, ctrl.adminGetOrderWalletHistory);
router.patch('/admin/orders/:orderId/close',      protectSuperAdmin, ctrl.adminCloseOrder);

// Hero video upload (Koyambedu home banner) — Super Admin only
const { uploadHeroVideo } = require('../config/cloudinary');
router.post('/admin/hero-video/upload', protectSuperAdmin, uploadHeroVideo.single('video'), (req, res) => {
  if (!req.file?.path) return res.status(400).json({ success: false, message: 'No video uploaded' });
  let url = req.file.path;
  // Belt-and-braces delivery-time cap on top of the upload-time transform
  // (see config/cloudinary.js uploadHeroVideo) — also protects any hero
  // video uploaded before that cap existed, without needing a re-upload.
  if (url.includes('res.cloudinary.com') && !url.includes('/upload/w_')) {
    url = url.replace('/upload/', '/upload/w_720,c_limit,q_auto,f_auto/');
  }
  // Cloudinary derives a poster frame by swapping the extension to .jpg
  const poster = url.replace(/\.(mp4|webm|mov|m4v)(\?.*)?$/i, '.jpg');
  res.json({ success: true, url, poster });
});
router.get  ('/admin/alerts',                     protectAdmin,      ctrl.adminGetAlerts);
router.patch('/admin/orders/:orderId/alerts/resolve', protectSuperAdmin, ctrl.adminResolveAlert);
router.patch('/admin/orders/:orderId/status',                         protectAdmin, ctrl.adminUpdateOrderStatus);
router.patch('/admin/orders/:orderId/reschedule',                     protectSuperAdmin, ctrl.adminRescheduleOrder);
router.patch('/admin/orders/:orderId/delivered',                      protectAdmin, ctrl.adminMarkDelivered);
router.patch('/admin/orders/:orderId/approve-review',                 protectSuperAdmin, ctrl.adminApproveOrderReview);
router.patch('/admin/orders/:orderId/cancel',                         protectSuperAdmin, ctrl.adminCancelOrder);
router.patch('/admin/orders/:orderId/items/:itemIndex/qty',           protectAdmin, ctrl.adminEditOrderItemQty);
router.patch('/admin/orders/:orderId/items/:itemIndex/decline',       protectAdmin, ctrl.adminDeclineOrderItem);
// Wallet refund request management (SuperAdmin)
router.get  ('/admin/refund-requests',                                protectAdmin, ctrl.adminGetRefundRequests);
router.patch('/admin/refund-requests/:walletId/:requestId',           protectAdmin, ctrl.adminUpdateRefundRequest);
// Users Cart — view in-progress (not-yet-ordered) customer carts (SuperAdmin)
router.get  ('/admin/carts',                                          protectSuperAdmin, ctrl.adminGetUserCarts);
// User Activity — everything a customer did (SuperAdmin)
router.get  ('/admin/activity',                                       protectSuperAdmin, activityCtrl.adminFeed);
router.get  ('/admin/activity/summary',                               protectSuperAdmin, activityCtrl.adminSummary);
router.get  ('/admin/activity/users',                                 protectSuperAdmin, activityCtrl.adminUsers);
router.get  ('/admin/activity/export',                                protectSuperAdmin, activityCtrl.adminExport);
router.get  ('/admin/activity/user/:userId',                          protectSuperAdmin, activityCtrl.adminProfile);
// Procurement Report — confirmed orders only, with purchased/comment checklist (SuperAdmin)
router.get  ('/admin/reports/procurement-confirmed',                  protectAdmin,      ctrl.adminProcurementReport);
router.patch('/admin/reports/procurement-confirmed/item',             protectAdmin,      ctrl.adminUpdateProcurementItem);
router.patch('/admin/reports/procurement-confirmed/bulk',              protectAdmin,      ctrl.adminBulkUpdateProcurementItems);
router.post ('/admin/reports/procurement-confirmed/share',            protectAdmin,      ctrl.adminShareProcurement);
router.get   ('/admin/pnl/parties',                                  protectAdmin,      ctrl.adminListExpenseParties);
router.post  ('/admin/pnl/parties',                                  protectAdmin,      ctrl.adminAddExpenseParty);
router.delete('/admin/pnl/parties',                                  protectAdmin,      ctrl.adminDeleteExpenseParty);
router.post  ('/admin/pnl/day-expenses',                             protectAdmin,      ctrl.adminAddDayExpense);
router.patch ('/admin/pnl/day-expenses/:id',                        protectAdmin,      ctrl.adminUpdateDayExpense);
router.delete('/admin/pnl/day-expenses/:id',                         protectAdmin,      ctrl.adminDeleteDayExpense);
// Add items to a customer's cart from an uploaded list (photo / Excel / CSV)
const listImport = require('../controllers/koyambeduListImportController');
router.post('/admin/cart-import/parse',    protectAdmin, listImport.uploadMiddleware, listImport.parse);
router.get ('/admin/cart-import/products', protectAdmin, listImport.searchProducts);
router.post('/admin/cart-import/apply',    protectAdmin, listImport.apply);
router.post('/admin/products/quick-add',   protectSuperAdmin, ctrl.adminQuickAddProduct);
// ── Procurement Manager portal (own login; sees ONLY procurement + order printing, never phone numbers) ──
const procPortal = require('../controllers/koyambeduProcurementPortalController');
const { authLimiter } = require('../middleware/rateLimiter');
router.post  ('/procurement-portal/login', authLimiter, procPortal.login);
router.get   ('/procurement-portal/me',                                  procPortal.protectProcurementManager, procPortal.me);
router.get   ('/procurement-portal/report',                              procPortal.protectProcurementManager, procPortal.report);
router.patch ('/procurement-portal/report/item',                         procPortal.protectProcurementManager, ctrl.adminUpdateProcurementItem);
router.patch ('/procurement-portal/report/bulk',                         procPortal.protectProcurementManager, ctrl.adminBulkUpdateProcurementItems);
router.post  ('/procurement-portal/report/share',                        procPortal.protectProcurementManager, ctrl.adminShareProcurement);
router.get   ('/procurement-portal/orders/print-list',                   procPortal.protectProcurementManager, ctrl.getOrdersForPrinting);
router.post  ('/procurement-portal/orders/:orderId/packing/mark-printed', procPortal.protectProcurementManager, ctrl.markItemsPrinted);
router.post  ('/procurement-portal/orders/:orderId/packing/reset',        procPortal.protectProcurementManager, ctrl.resetPackingProgress);
// Super Admin manages the procurement managers
router.get   ('/admin/procurement-managers',        protectSuperAdmin, procPortal.adminList);
router.post  ('/admin/procurement-managers',        protectSuperAdmin, procPortal.adminCreate);
router.patch ('/admin/procurement-managers/:id',    protectSuperAdmin, procPortal.adminUpdate);
router.delete('/admin/procurement-managers/:id',    protectSuperAdmin, procPortal.adminDelete);
router.get  ('/admin/procurers',                                      protectAdmin,      ctrl.adminListProcurers);
router.post ('/admin/procurers',                                      protectAdmin,      ctrl.adminAddProcurer);
router.delete('/admin/procurers',                                    protectAdmin,      ctrl.adminDeleteProcurer);

// Daily P&L report — see computeKoyambeduPnLForCycle in koyambeduController.js
router.get  ('/admin/pnl/margin-report',   protectAdmin, ctrl.adminMarginReport);
router.get  ('/admin/pnl/daily-expense',   protectAdmin, ctrl.adminGetDailyExpense);
router.patch('/admin/pnl/daily-expense',   protectAdmin, ctrl.adminSetDailyExpense);
router.get  ('/admin/pnl/summary',         protectAdmin, ctrl.adminPnLSummary); // must be before /admin/pnl/day if ever param-based; both are static here so order is fine
router.get  ('/admin/pnl/day',             protectAdmin, ctrl.adminPnLDay);
router.get  ('/admin/pnl/export',          protectAdmin, ctrl.adminExportPnL);
router.patch('/admin/orders/:orderId/items/:itemId/procurement-cost', protectAdmin, ctrl.adminSetItemProcurementCost);
// One-time data repair — recomputes cutoffCycle from deliveryDate for orders
// placed before that fix went live (see koyambeduController.fixProcurementCutoffCycle).
router.post ('/admin/fix-cutoff-cycle',                                protectSuperAdmin, ctrl.fixProcurementCutoffCycle);

router.get  ('/admin/notifications/audience-count',                   protectAdmin,      ctrl.adminPreviewOfferAudience);
router.post ('/admin/notifications/broadcast',                        protectAdmin,      ctrl.adminBroadcastOffer);
router.get  ('/admin/notifications/history',                          protectAdmin,      ctrl.adminGetOfferBroadcasts);
// All-customer wallet management (SuperAdmin)
router.get  ('/admin/wallets',                                        protectSuperAdmin, ctrl.adminGetAllWallets);
router.get  ('/admin/wallets/:walletId/transactions',                 protectSuperAdmin, ctrl.adminGetWalletTransactions);
router.post ('/admin/wallets/:walletId/manual-credit',                protectSuperAdmin, ctrl.adminWalletManualCredit);
router.post ('/admin/wallets/:walletId/manual-debit',                 protectSuperAdmin, ctrl.adminWalletManualDebit);
router.get  ('/admin/sellers',                    protectAdmin,      ctrl.adminGetSellers);
router.post ('/admin/sellers',                    protectSuperAdmin, ctrl.adminCreateSeller);
router.patch('/admin/sellers/:sellerId/approve',  protectAdmin,      ctrl.adminApproveSeller);
router.patch('/admin/sellers/:sellerId/toggle',   protectAdmin,      ctrl.adminToggleSeller);
router.patch('/admin/sellers/:sellerId/contact',  protectSuperAdmin, ctrl.adminEditSellerContact);
router.get  ('/admin/categories',                 protectAdmin, ctrl.adminGetCategories);
router.post ('/admin/categories',                 protectAdmin, ctrl.adminCreateCategory);
router.put  ('/admin/categories/:catId',          protectAdmin, ctrl.adminEditCategory);
router.patch('/admin/categories/:catId/approve',  protectAdmin, ctrl.adminApproveCategory);
router.get  ('/admin/analytics',                  protectAdmin, ctrl.adminAnalytics);
router.get  ('/admin/products',                              protectAdmin,      ctrl.adminGetAllProducts);
router.get  ('/admin/quotation/pdf',                         protectAdmin,      ctrl.adminGenerateQuotationPDF);
router.get  ('/admin/products/pending',                      protectSuperAdmin, ctrl.adminGetPendingProducts);
router.post ('/admin/products/:productId/approve',           protectSuperAdmin, ctrl.adminApproveProduct);
router.post ('/admin/products/:productId/reject',            protectSuperAdmin, ctrl.adminRejectProduct);
router.post ('/admin/products/:productId/approve-edit',      protectSuperAdmin, ctrl.adminApproveProductEdit);
router.post ('/admin/products/:productId/reject-edit',       protectSuperAdmin, ctrl.adminRejectProductEdit);
router.put   ('/admin/products/:productId',                  protectAdmin,      ctrl.adminUpdateProduct);
router.patch ('/admin/products/:productId/toggle',           protectAdmin,      ctrl.adminToggleProduct);
router.post  ('/admin/products/bulk-availability',           protectAdmin,      ctrl.adminBulkSetAvailability);
router.delete('/admin/products/:productId',                  protectSuperAdmin, ctrl.adminDeleteProduct);
router.post  ('/admin/sellers/:sellerId/products',           protectAdmin,      ctrl.adminCreateProduct);

// SellerAdmin management
router.post ('/admin/sellers/:sellerId/review-edit', protectSuperAdmin, ctrl.adminReviewSellerEdit); // SuperAdmin approves/rejects SA edit request
router.get  ('/admin/user-search',                protectAdmin,      ctrl.adminUserSearch);          // any admin can search users
router.post ('/admin/seller-admins',              protectAdmin,      ctrl.adminCreateSellerAdmin);   // any admin can create
router.get  ('/admin/seller-admins',              protectAdmin,      ctrl.adminGetSellerAdmins);     // any admin can list
router.patch('/admin/seller-admins/:saId/approve',protectSuperAdmin, ctrl.adminApproveSellerAdmin); // superAdmin only to approve/reject

// ── Admin cost update (internal, never shown to customer) ────────
router.patch('/admin/orders/:orderId/costs',             protectAdmin, ctrl.adminUpdateOrderCosts);
// ── Partial Razorpay refund ────────────────────────────────────
router.patch('/admin/orders/:orderId/partial-refund',    protectSuperAdmin, ctrl.adminPartialRefund);
// Procurement invoice — generate final invoice with actual prices + wallet adjustment
router.post ('/admin/orders/:id/procurement-invoice',   protectSuperAdmin, ctrl.generateProcurementInvoice);
// Manual price revision trigger — Super Admin can force-apply daily price changes to a single order
router.post ('/admin/orders/:orderId/apply-price-revision', protectSuperAdmin, ctrl.adminApplyPriceRevision);
// ── Reports ───────────────────────────────────────────────────────
router.get('/admin/reports/order-report',            protectAdmin, ctrl.adminOrderReport);
router.get('/admin/reports/product-consolidation',   protectAdmin, ctrl.adminProductConsolidationReport);
router.get('/admin/reports/cashflow',                protectAdmin, ctrl.adminCashflowReport);
const customReport = require('../controllers/koyambeduReportController');
router.get('/admin/reports/custom',                  protectAdmin, customReport.run);
router.get('/admin/reports/custom/export',           protectAdmin, customReport.exportFile);
router.get('/admin/reports/custom/options',          protectAdmin, customReport.options);

// ── SuperAdmin: wipe all Koyambedu data ──────
router.delete('/admin/wipe-all', protectSuperAdmin, ctrl.adminWipeAll);

// ══════════════════════════════════════════════
// FEATURE 4 — Daily Price Update Panel
// ══════════════════════════════════════════════
router.get  ('/seller-admin/daily-price',            protectSellerAdmin, ctrl.getDailyPricePanel);
router.patch('/seller-admin/daily-price/:productId', protectSellerAdmin, ctrl.updateDailyPrice);
router.post ('/seller-admin/daily-price/bulk',       protectSellerAdmin, ctrl.bulkUpdateDailyPrice);
router.get  ('/admin/daily-price',                   protectAdmin,       ctrl.getDailyPricePanel);
router.patch('/admin/daily-price/:productId',        protectAdmin,       ctrl.updateDailyPrice);
router.post ('/admin/daily-price/bulk',              protectAdmin,       ctrl.bulkUpdateDailyPrice);

// ══════════════════════════════════════════════
// FEATURE 5 — Price History
// ══════════════════════════════════════════════
router.get('/seller-admin/price-history', protectSellerAdmin, ctrl.getPriceHistory);
router.get('/admin/price-history',        protectAdmin,       ctrl.getPriceHistory);

// ══════════════════════════════════════════════
// FEATURE 6 — Forecast Price
// ══════════════════════════════════════════════
router.get  ('/seller-admin/forecast',                    protectSellerAdmin, ctrl.getForecasts);
router.patch('/seller-admin/forecast/:productId',         protectSellerAdmin, ctrl.setForecastPrice);
router.post ('/seller-admin/forecast/:productId/approve', protectSellerAdmin, ctrl.approveForecast);
router.get  ('/admin/forecast',                           protectAdmin,       ctrl.getForecasts);
router.patch('/admin/forecast/:productId',                protectAdmin,       ctrl.setForecastPrice);
router.post ('/admin/forecast/:productId/approve',        protectAdmin,       ctrl.approveForecast);

// ══════════════════════════════════════════════
// FEATURES 7–10 — Reports & Dashboard Stats
// ══════════════════════════════════════════════
// Admin daily price panel (with optional sellerAdmin filter)
router.get  ('/admin/daily-price',            protectAdmin, ctrl.getDailyPricePanel);
router.patch('/admin/daily-price/:productId', protectAdmin, ctrl.updateDailyPrice);
router.post ('/admin/daily-price/bulk',       protectAdmin, ctrl.bulkUpdateDailyPrice);
router.get('/admin/reports/procurement',        protectAdmin,       ctrl.procurementReport);
router.get('/admin/reports/slot-wise',          protectAdmin,       ctrl.slotWiseReport);
router.get('/admin/reports/destination',        protectAdmin,       ctrl.destinationReport);
router.get('/admin/reports/dashboard',          protectAdmin,       ctrl.dashboardStats);
router.get('/seller-admin/reports/procurement', protectSellerAdmin, ctrl.procurementReport);
router.get('/seller-admin/reports/slot-wise',   protectSellerAdmin, ctrl.slotWiseReport);
router.get('/seller-admin/reports/destination', protectSellerAdmin, ctrl.destinationReport);
router.get('/seller-admin/reports/dashboard',   protectSellerAdmin, ctrl.dashboardStats);

// ══════════════════════════════════════════════
// FEATURE 12 — Special Occasion Requests
// ══════════════════════════════════════════════
router.post ('/special-request',                     optionalAuth,       ctrl.submitSpecialRequest);
router.get  ('/admin/special-requests',              protectAdmin,       ctrl.getSpecialRequests);
router.patch('/admin/special-requests/:id',          protectAdmin,       ctrl.updateSpecialRequest);
router.get  ('/seller-admin/special-requests',       protectSellerAdmin, ctrl.getSpecialRequests);
router.patch('/seller-admin/special-requests/:id',   protectSellerAdmin, ctrl.updateSpecialRequest);

// ══════════════════════════════════════════════
// DELIVERY SCHEDULE MANAGEMENT — Super Admin only
// ══════════════════════════════════════════════
router.get  ('/admin/schedule/stats',                             protectSuperAdmin, schedCtrl.getScheduleStats);
router.get  ('/admin/schedule/config',                            protectSuperAdmin, schedCtrl.adminGetConfig);
router.put  ('/admin/schedule/config',                            protectSuperAdmin, schedCtrl.adminSaveConfig);
router.post ('/admin/schedule/advance-open',                      protectSuperAdmin, schedCtrl.setAdvanceOpen);
router.get  ('/admin/schedule',                                   protectSuperAdmin, schedCtrl.adminGetSchedules);
router.post ('/admin/schedule/generate',                          protectSuperAdmin, schedCtrl.generateSchedules);
router.patch('/admin/schedule/:id/status',                        protectSuperAdmin, schedCtrl.toggleDateStatus);
router.patch('/admin/schedule/:id/slots/:slotKey/status',         protectSuperAdmin, schedCtrl.toggleSlotStatus);
router.patch('/admin/schedule/:id/slots/:slotKey/capacity',       protectSuperAdmin, schedCtrl.updateSlotCapacity);

// ══════════════════════════════════════════════
// WHATSAPP INBOX — Super Admin only
// ══════════════════════════════════════════════
const hubCtrl = require('../controllers/koyambeduHubController');
router.get('/admin/hubs', protectSuperAdmin, hubCtrl.list);
router.put('/admin/hubs', protectSuperAdmin, hubCtrl.save);
router.get('/admin/hubs/explain', protectSuperAdmin, hubCtrl.explain);
const waCtrl = require('../controllers/whatsappWebhookController');
router.get   ('/admin/whatsapp/messages',           protectSuperAdmin, waCtrl.listMessages);
router.get   ('/admin/whatsapp/messages/export',    protectSuperAdmin, waCtrl.exportMessages);
router.get   ('/admin/whatsapp/messages/:id/media', protectSuperAdmin, waCtrl.getMedia);
router.patch ('/admin/whatsapp/messages/:id/read',  protectSuperAdmin, waCtrl.markRead);
router.post  ('/admin/whatsapp/messages/:id/reply', protectSuperAdmin, waCtrl.replyToMessage);
router.patch ('/admin/whatsapp/messages/read-all',  protectSuperAdmin, waCtrl.markAllRead);

// ══════════════════════════════════════════════
// REGISTERED BUSINESS PROGRAMME (master switch, enquiries, special discount + pay on delivery)
// ══════════════════════════════════════════════
const bizCtrl = require('../controllers/koyambeduBusinessController');
router.get  ('/business/config',                  bizCtrl.publicConfig);
router.post ('/business/enquiry',    optionalAuth, bizCtrl.submitEnquiry);
router.get  ('/business/me',         protect,      bizCtrl.myProfile);
router.get  ('/admin/business/config',            protectAdmin, bizCtrl.adminGetConfig);
router.put  ('/admin/business/config',            protectSuperAdmin, bizCtrl.adminSetConfig);
router.get  ('/admin/business/leads',             protectAdmin, bizCtrl.adminLeads);
router.patch('/admin/business/leads/:id',         protectAdmin, bizCtrl.adminUpdateLead);
router.get  ('/admin/business/customers',         protectAdmin, bizCtrl.adminCustomers);
router.post ('/admin/business/customers',         protectAdmin, bizCtrl.adminAddCustomer);
router.patch('/admin/business/customers/:id',     protectAdmin, bizCtrl.adminUpdateCustomer);
router.delete('/admin/business/customers/:id',    protectAdmin, bizCtrl.adminRemoveCustomer);
router.patch('/admin/business/orders/:orderId/cod-collected', protectAdmin, bizCtrl.adminMarkCodCollected);

module.exports = router;
