const express = require('express');
const router = express.Router();
const c = require('../controllers/themeController');
const { optionalAuth } = require('../middleware/auth');
const { protectSuperAdmin } = require('../middleware/adminAuth');

router.get('/active', c.getActive);                                   // public: the theme live right now (or null)
router.post('/santa-gift', optionalAuth, c.santaGift);                              // public: Santa hands out one of the live theme's gift codes
router.get('/admin',                 ...protectSuperAdmin, c.list);
router.post('/admin',                ...protectSuperAdmin, c.create);
router.post('/admin/deactivate',     ...protectSuperAdmin, c.deactivate);
router.put('/admin/:id',             ...protectSuperAdmin, c.update);
router.delete('/admin/:id',          ...protectSuperAdmin, c.remove);
router.post('/admin/:id/activate',   ...protectSuperAdmin, c.activate);

module.exports = router;
