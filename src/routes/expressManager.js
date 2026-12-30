// ============================================
// EPTOMART EXPRESS — Store Manager / Owner Routes
// Mounted at /api/express/manager. Login is public; everything else
// requires a valid store session (protectExpressManager) — either the legacy
// manager-password token OR a normal Eptomart login of a user an owner/admin
// assigned to the store.
//
// Roles (requireExpressRole): owner = everything; manager = fulfil/close
// orders + stock availability; accountant = accounts, expenses, read-only
// orders. A record with no role is an owner.
// ============================================
const express = require('express');
const router = express.Router();
const authCtrl = require('../controllers/expressManagerAuthController');
const ctrl = require('../controllers/expressManagerController');
const owner = require('../controllers/expressOwnerController');
const { protectExpressManager, requireExpressRole } = require('../middleware/expressAuth');
const { protect } = require('../middleware/auth');
const { uploadExpressProduct } = require('../config/cloudinary');

// Turns upload errors (type/size) into a clean 400 instead of a crash
const imageUpload = (req, res, next) => uploadExpressProduct.single('image')(req, res, (err) => {
  if (err) return res.status(400).json({ success: false, message: err.message || 'Image upload failed' });
  next();
});

const any    = [protectExpressManager];
const ops    = [protectExpressManager, requireExpressRole('owner', 'manager')];
const money  = [protectExpressManager, requireExpressRole('owner', 'accountant')];
const ownerO = [protectExpressManager, requireExpressRole('owner')];

router.post('/login', authCtrl.login);
router.get ('/me',    ...any, authCtrl.me);

router.get  ('/dashboard',      ...any, ctrl.getDashboard);
router.get  ('/store',          ...any, ctrl.getMyStore);
router.patch('/store/toggle',   ...ops, ctrl.toggleMyStore);

router.get  ('/products',                          ...ops, ctrl.listMyStoreProducts);
router.get  ('/products/print-list',               ...ops, ctrl.listMyStoreProductsForPrint);
router.patch('/products/:storeProductId/toggle',   ...ops, ctrl.toggleProductAvailability);
router.post ('/products/:storeProductId/loss',     ...ops, ctrl.recordLoss);
router.get  ('/stock-logs',                        ...ops, ctrl.listMyStockLogs);
router.get  ('/stock-logs/pending-ack',            ...ops, ctrl.listPendingAcknowledgements);
router.post ('/stock-logs/:logId/acknowledge',     ...ops, ctrl.acknowledgeStock);

router.get ('/inventory-requests',  ...ops, ctrl.listMyInventoryRequests);
router.post('/inventory-requests',  ...ops, ctrl.createInventoryRequest);

// Orders: everyone on the team can VIEW; only owner/manager can move/close them.
router.get  ('/orders',                          ...any, ctrl.listMyOrders);
router.get  ('/orders-export',                   ...any, ctrl.exportMyOrders);
router.patch('/orders/:orderId/status',          ...ops, ctrl.updateOrderStatus);
router.patch('/orders/:orderId/delivery-expense',...ops, ctrl.recordDeliveryExpense);
router.get  ('/orders/:orderId/decline-preview', ...ops, ctrl.previewDecline);
router.post ('/orders/:orderId/decline-items',   ...ops, ctrl.declineOrderItems);

// ── Store OWNER tools (all scoped to the caller's own store) ─────────────
router.get  ('/owner-access',               protect, owner.ownerAccess);
router.get  ('/owner/overview',             ...money, owner.overview);
router.get  ('/owner/purchases',            ...money, owner.purchasesReport);
router.post ('/owner/purchases/apply-costs', ...ownerO, owner.applyPurchaseCosts);
router.get  ('/owner/wallet/lookup',        ...ownerO, owner.ownerWalletLookup);
router.post ('/owner/wallet/credit',        ...ownerO, owner.ownerWalletCredit);
router.get  ('/owner/catalog',              ...ownerO, owner.listCatalog);
// Sub-stores assigned to this store by the admin (owner can only ever touch their own store's)
const subCtrl = require('../controllers/expressSubStoreController');
const avail = require('../controllers/expressAvailabilityController');
router.get  ('/owner/availability',          ...ownerO, avail.ownerGet);
router.patch('/owner/availability',          ...ownerO, avail.ownerSet);
router.get  ('/owner/closure-reasons',       ...ownerO, avail.ownerReasons);
router.get  ('/owner/sub-stores',           ...ownerO, subCtrl.ownerGet);
router.get  ('/owner/sub-stores/products',  ...ownerO, subCtrl.ownerProducts);
router.get  ('/owner/sub-stores/report',    ...ownerO, subCtrl.ownerReport);
router.patch('/owner/sub-stores/products',  ...ownerO, subCtrl.ownerAssignProducts);
router.patch('/owner/sub-stores/:id/banner', ...ownerO, subCtrl.ownerBanner);
router.post ('/owner/items',                ...ownerO, owner.saveItem);
router.post ('/owner/products',             ...ownerO, owner.createOwnProduct);
router.post ('/owner/upload-image',         ...ownerO, imageUpload, owner.uploadImage);
router.delete('/owner/items/:productId',    ...ownerO, owner.removeItem);
router.patch('/owner/items/:productId/plu', ...ownerO, owner.setItemPlu);
router.patch('/owner/items/:productId/limits', ...ownerO, owner.setItemLimits);
router.post  ('/owner/products/translate-name', ...ownerO, owner.translateName);
router.post  ('/owner/products/generate-description', ...ownerO, owner.generateDescription);
router.get   ('/owner/shop-layout',         ...ownerO, owner.getShopLayout);
router.patch ('/owner/shop-layout',         ...ownerO, owner.setShopLayout);
router.get   ('/owner/categories',          ...ownerO, owner.listCategories);
router.post  ('/owner/categories',          ...ownerO, owner.createCategory);
router.get   ('/owner/price-review',          ...ownerO, owner.getPriceReview);
router.post  ('/owner/price-review/ack',      ...ownerO, owner.ackPriceReview);
router.post  ('/owner/categories/photo',    ...ownerO, owner.setCategoryPhoto);
router.patch ('/owner/categories/:id',      ...ownerO, owner.renameCategory);
router.delete('/owner/categories/:id',      ...ownerO, owner.deleteCategory);
router.post ('/owner/items/:productId/stock', ...ownerO, owner.setItemStock);
router.patch('/owner/products/:productId',  ...ownerO, owner.updateOwnProduct);
router.delete('/owner/products/:productId', ...ownerO, owner.deleteOwnProduct);
router.post  ('/owner/items/bulk-delete',    ...ownerO, owner.bulkDelete);
router.get  ('/owner/pos-users',            ...ownerO, owner.listMyPOSUsers);
router.post ('/owner/pos-users',            ...ownerO, owner.createMyPOSUser);
router.patch('/owner/pos-users/:posUserId', ...ownerO, owner.updateMyPOSUser);
router.get  ('/owner/accounts',             ...money, owner.myAccounts);
const settle = require('../controllers/expressSettlementController');
router.get  ('/owner/settlements',          ...money, settle.mine);
router.get  ('/owner/settlements/:id',      ...money, settle.mineOne);
router.get  ('/owner/expenses',             ...money, owner.myExpenses);
router.post ('/owner/expenses',             ...money, owner.addMyExpense);
router.delete('/owner/expenses/:expenseId', ...money, owner.deleteMyExpense);

// Delivery & store settings: owner sets everything; a manager may hold/resume
router.get  ('/owner/store',                     ...ownerO, owner.getStoreSettings);
router.patch('/owner/store/delivery-slots',      ...ownerO, owner.updateMyDeliverySlots);
router.patch('/owner/store/delivery-fee',        ...ownerO, owner.updateMyDeliveryFee);
router.patch('/owner/store/toggle-pause',        ...ops,    owner.toggleMyPause);
router.patch('/owner/store/toggle-online-shop',  ...ownerO, owner.toggleMyOnlineShop);

// GST / invoice profile — set once by the owner (locked after the first final invoice)
router.get  ('/owner/gst',                       ...ownerO, owner.getGst);
router.put  ('/owner/gst',                       ...ownerO, owner.saveGst);

// Team (manager / accountant profiles) and WhatsApp order-alert numbers
router.get   ('/owner/team',                ...ownerO, owner.listTeam);
router.post  ('/owner/team',                ...ownerO, owner.addTeamMember);
router.patch ('/owner/team/:memberId',      ...ownerO, owner.updateTeamMember);
router.delete('/owner/team/:memberId',      ...ownerO, owner.removeTeamMember);
router.get   ('/owner/alerts',              ...ownerO, owner.getAlerts);
router.put   ('/owner/alerts',              ...ownerO, owner.setAlerts);

module.exports = router;
