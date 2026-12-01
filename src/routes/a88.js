// A88 super store — Super Admin only. Mounted at /api/koyambedu/a88
const express = require('express');
const router = express.Router();
const c = require('../controllers/a88Controller');
const { protectSuperAdmin } = require('../middleware/adminAuth');
router.use(protectSuperAdmin);

router.get('/items', c.listItems);
router.post('/sync', c.sync);
router.get('/catalog', c.catalog);

router.get('/purchases', c.listPurchases);
router.post('/purchases', c.createPurchase);
router.delete('/purchases/:id', c.deletePurchase);

router.get('/settlement', c.previewSettlement);
router.post('/settlement', c.saveSettlement);
router.post('/settlement/reopen', c.reopen);

router.get('/stores', c.listStores);
router.post('/stores', c.createStore);
router.patch('/stores/:id', c.updateStore);
router.get('/express-stores', c.expressStoresLite);
router.post('/transfer', c.transfer);

router.post('/bills/generate', c.generateBills);
router.get('/bills', c.listBills);
router.patch('/bills/:id/settle', c.settleBill);
router.get('/movements', c.listMovements);
router.get('/pending', c.pending);
router.post('/pending/:id/cancel', c.cancelPending);
module.exports = router;
