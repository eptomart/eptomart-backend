// Personal coupons (assignedUser set) can only be redeemed by that user; others (null) by anyone.
// Use inside an EptoFreshCoupon query: { ...base, assignedUser: forUser(userId) }
exports.forUser = (userId) => (userId ? { $in: [null, userId] } : null);
