const jwt = require('jsonwebtoken');

function verifyToken(req, res, next) {
  const authorization = req.get('authorization');
  if (!authorization) {
    return res.status(401).json({ error: 'Access denied. No token provided.' });
  }

  const parts = authorization.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') {
    return res.status(401).json({ error: 'Authorization header must use Bearer token format.' });
  }

  if (!process.env.JWT_SECRET) {
    console.error('JWT_SECRET is not configured.');
    return res.status(500).json({ error: 'Authentication is unavailable.' });
  }

  try {
    const decoded = jwt.verify(parts[1], process.env.JWT_SECRET);
    if (!decoded || typeof decoded !== 'object' || !Number.isSafeInteger(decoded.user_id)) {
      return res.status(403).json({ error: 'Invalid or expired token.' });
    }

    req.user = decoded;
    return next();
  } catch (error) {
    return res.status(403).json({ error: 'Invalid or expired token.' });
  }
}

module.exports = verifyToken;
