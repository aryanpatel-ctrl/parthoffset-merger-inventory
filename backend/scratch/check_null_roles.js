const mongoose = require('mongoose');
require('dotenv').config();

const connectDB = require('../db/connect');
const User = require('../core/models/user.model');
require('../core/models/role.model'); // Register Role schema

async function check() {
  await connectDB();
  console.log("Connected to database.\n");

  const users = await User.find({ status: 1 }).populate('roles');
  console.log(`Checking ${users.length} active users for null/invalid roles...`);

  let count = 0;
  users.forEach(u => {
    const hasNullRole = u.roles && u.roles.some(r => r === null);
    if (hasNullRole) {
      console.log(`[ALERT] User "${u.name}" (ID: ${u._id}) has a NULL/invalid role in their roles array!`);
      console.log(`Raw roles array in DB:`, u.toObject().roles);
      count++;
    }
  });

  if (count === 0) {
    console.log("All active users have valid, successfully populated roles.");
  } else {
    console.log(`Found ${count} users with invalid role references.`);
  }

  mongoose.connection.close();
}

check().catch(err => {
  console.error(err);
  mongoose.connection.close();
});
