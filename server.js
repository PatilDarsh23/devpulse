require('dotenv').config();

const express = require('express');
const cors = require('cors');
const path = require('path');
const db = require('./config/db');
const authRoutes = require('./routes/auth');
const serviceRoutes = require('./routes/services');

const app = express();
const port = Number(process.env.PORT) || 3000;
const databaseName = process.env.MYSQLDATABASE || process.env.DB_NAME;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/api/auth', authRoutes);
app.use('/api/services', serviceRoutes);

app.get('/api/health', async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT COUNT(*) AS service_count FROM cloud_services'
    );

    res.json({
      status: 'online',
      database: databaseName,
      tracked_services: Number(rows[0].service_count),
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.error('Health check query failed:', error.message);
    res.status(500).json({
      status: 'error',
      message: 'Database query failed'
    });
  }
});

async function startServer() {
  if (!process.env.JWT_SECRET) {
    console.error('JWT_SECRET must be set before the server can start.');
    process.exitCode = 1;
    return;
  }

  let connection;

  try {
    connection = await db.getConnection();
  } catch (error) {
    console.error('MySQL Connection Failed:', error.message);
    await db.end();
    process.exitCode = 1;
    return;
  }

  connection.release();
  console.log(`Connected to MySQL database: ${databaseName}`);

  app.listen(port, '0.0.0.0', () => {
    console.log(`DevPulse server running on port ${port}`);
  });
}

startServer();
