function requireLogin(req, res, next) {
  if (req.session && req.session.user) return next();
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Unauthorized' });
  return res.redirect('/login');
}

function forceChangePassword(req, res, next) {
  if (req.session?.user?.mustChangePassword && !['/settings', '/logout'].includes(req.path) && !req.path.startsWith('/api/')) {
    req.flashMsg = 'Demi keamanan, wajib ganti username/password default di menu Setting.';
    return res.redirect('/settings?force=1');
  }
  next();
}

module.exports = { requireLogin, forceChangePassword };
