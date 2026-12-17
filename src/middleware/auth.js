function requireAuth(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({ message: "Please log in to continue." });
  }
  next();
}

function requireRole(...allowedRoles) {
  const roles = allowedRoles.flat();
  return (req, res, next) => {
    if (!req.session.user) {
      return res.status(401).json({ message: "Please log in." });
    }
    if (!roles.includes(req.session.user.role)) {
      return res.status(403).json({ message: "You are not allowed to perform this action." });
    }
    next();
  };
}

module.exports = { requireAuth, requireRole };
