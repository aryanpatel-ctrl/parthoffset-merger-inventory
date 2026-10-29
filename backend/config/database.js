/**
 * Database configuration and connection
 * Handles MongoDB connection with retry logic
 */

const mongoose = require('mongoose');
const appConfig = require('./app.config');

// Connection options
const options = {
  maxPoolSize: 10,
  serverSelectionTimeoutMS: 5000,
  socketTimeoutMS: 45000,
};

/**
 * Connect to MongoDB with retry logic
 * @param {number} retries - Number of retries (default: 5)
 * @param {number} delay - Delay between retries in ms (default: 5000)
 */
const connectDB = async (retries = 5, delay = 5000) => {
  for (let i = 0; i < retries; i++) {
    try {
      const conn = await mongoose.connect(appConfig.mongoUri, options);

      console.log(`MongoDB Connected: ${conn.connection.host}`);

      // Ensure stale unique index artWorkNumber_1 on orderreceiveds is dropped if present
      try {
        const orderReceivedColl = mongoose.connection.db.collection('orderreceiveds');
        const indexes = await orderReceivedColl.indexes();
        if (indexes.some(idx => idx.name === 'artWorkNumber_1')) {
          await orderReceivedColl.dropIndex('artWorkNumber_1');
          console.log('Automatically dropped stale artWorkNumber_1 unique index from orderreceiveds collection.');
        }
      } catch (dropErr) {
        // Ignore drop errors if collection doesn't exist yet
      }

      // Connection event handlers
      mongoose.connection.on('error', (err) => {
        console.error('MongoDB connection error:', err);
      });

      mongoose.connection.on('disconnected', () => {
        console.warn('MongoDB disconnected');
      });

      mongoose.connection.on('reconnected', () => {
        console.log('MongoDB reconnected');
      });

      return conn;
    } catch (error) {
      console.error(`MongoDB connection attempt ${i + 1} failed:`, error.message);

      if (i === retries - 1) {
        console.error('All MongoDB connection attempts failed');
        throw error;
      }

      console.log(`Retrying in ${delay / 1000} seconds...`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
};

/**
 * Disconnect from MongoDB
 * Used for graceful shutdown and testing
 */
const disconnectDB = async () => {
  try {
    await mongoose.connection.close();
    console.log('MongoDB connection closed');
  } catch (error) {
    console.error('Error closing MongoDB connection:', error);
    throw error;
  }
};

module.exports = {
  connectDB,
  disconnectDB,
};
