require('dotenv').config();
const express = require('express');
const path = require('path');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const cors = require('cors');
const bodyParser = require('body-parser');
const authRoutes = require('./routes/auth');

// Import routes and models
const dataRoutes = require('./routes/dataRoutes');
const removedMedicinesRoute = require('./routes/removedMedicines');

const app = express();
const JWT_SECRET = process.env.JWT_SECRET || 'your_jwt_secret'; // Use a secure secret in production
const mongoURI = process.env.MONGO_URI;
let mongoConnectionPromise;

// Middleware
app.use(cors());
app.use(express.json());
app.use(bodyParser.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/output', express.static(path.join(__dirname, 'output')));
app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

const connectToMongo = () => {
  if (mongoose.connection.readyState === 1) return Promise.resolve();
  if (!mongoURI) return Promise.reject(new Error('MONGO_URI is not configured'));

  if (!mongoConnectionPromise) {
    mongoConnectionPromise = mongoose.connect(mongoURI, { serverSelectionTimeoutMS: 10000 })
      .then(() => console.log('MongoDB connection successful!'))
      .catch((error) => {
        mongoConnectionPromise = null;
        throw error;
      });
  }

  return mongoConnectionPromise;
};

mongoose.connection.on('disconnected', () => {
  mongoConnectionPromise = null;
});

app.use('/api', async (req, res, next) => {
  const databaseFreePaths = ['/upload/temp', '/preview/highvalue', '/preview/priority'];
  if (databaseFreePaths.includes(req.path)) return next();

  try {
    await connectToMongo();
    next();
  } catch (error) {
    console.error('MongoDB connection failed:', error.name, error.code || '');
    res.status(503).json({
      message: 'Database unavailable',
      error: 'Could not connect to MongoDB. Check MONGO_URI and database network access.',
    });
  }
});

// Mount Routes
app.use('/api', authRoutes); // <-- Register/login routes
app.use('/api', dataRoutes); // <-- API routes
app.use('/api/removed-medicines', removedMedicinesRoute); // <-- Removed items routes

// Protected route example
const authMiddleware = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.userId = decoded.id;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }
};

app.get('/protected', authMiddleware, (req, res) => {
  res.json({ message: 'This is a protected route' });
});

// Static page routes
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/removed-medicines', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'removedMedicines.html'));
});

// Start server
// Export app for Lambda
module.exports = app;

// Start server locally (ONLY when run directly, not by Lambda)
if (require.main === module) {
  const PORT = process.env.PORT || 3001;
  app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}