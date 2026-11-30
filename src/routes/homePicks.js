const express = require('express');
const router = express.Router();
const c = require('../controllers/homePicksController');
const { protectSuperAdmin } = require('../middleware/adminAuth');

router.get('/', c.getPublicPicks);                                     // public: resolved cards for the home page
router.get('/admin',          ...protectSuperAdmin, c.adminList);
router.put('/admin/settings', ...protectSuperAdmin, c.adminSettings);  // master switch + title
router.get('/admin/search',   ...protectSuperAdmin, c.adminSearch);
router.post('/admin',         ...protectSuperAdmin, c.adminAdd);
router.put('/admin/order',    ...protectSuperAdmin, c.adminReorder);
router.patch('/admin/:id',    ...protectSuperAdmin, c.adminUpdate);
router.delete('/admin/:id',   ...protectSuperAdmin, c.adminRemove);

module.exports = router;
