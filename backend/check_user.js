const mongoose = require('mongoose');
require('dotenv').config();

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/parthoffsets';

async function checkUser() {
  try {
    await mongoose.connect(MONGO_URI);
    console.log('Connected\n');

    const db = mongoose.connection.db;
    const users = await db.collection('users').find({ status: { $ne: 2 } }).limit(5).toArray();

    console.log('Users found:', users.length);
    users.forEach(u => {
      console.log(`- ${u.userName || u.username} (role: ${u.roleId})`);
    });

  } catch (error) {
    console.error('Error:', error);
  } finally {
    await mongoose.disconnect();
  }
}

checkUser();
