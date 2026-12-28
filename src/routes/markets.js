const router = require('express').Router();
const ctrl = require('../controllers/marketController');
const { protectSuperAdmin, protectAdmin } = require('../middleware/adminAuth');

// Public: which markets exist / which one serves me
router.get('/public',  ctrl.publicMarkets);
router.get('/resolve', ctrl.resolveMarket);

// Market owners: which markets can I manage?
router.get('/mine', ...[].concat(protectAdmin), ctrl.myMarkets);

// Super admin only
router.get   ('/',                         ...protectSuperAdmin, ctrl.listMarkets);
router.post  ('/',                         ...protectSuperAdmin, ctrl.createMarket);
router.patch ('/:id',                      ...protectSuperAdmin, ctrl.updateMarket);
router.post  ('/:id/status',               ...protectSuperAdmin, ctrl.setStatus);
router.post  ('/:id/clone',                ...protectSuperAdmin, ctrl.cloneMarket);
router.post  ('/:id/owners',               ...protectSuperAdmin, ctrl.addOwner);
router.delete('/:id/owners/:userId',       ...protectSuperAdmin, ctrl.removeOwner);

module.exports = router;
