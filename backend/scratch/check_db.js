// const mongoose = require('mongoose');
// require('dotenv').config();

// const MONGO_URI = process.env.MONGO_URI;

// async function checkDb() {
//   try {
//     await mongoose.connect(MONGO_URI);
//     console.log('Connected successfully!');
//     console.log('Database Name:', mongoose.connection.name);

//     const db = mongoose.connection.db;
//     const users = await db.collection('users').find({}).toArray();
//     console.log('All Users in DB:');
//     users.forEach(u => {
//       console.log(`- Username: ${u.userName || u.username}, Status: ${u.status}, RoleId: ${u.roleId}`);
//     });

//   } catch (error) {
//     console.error('Error:', error);
//   } finally {
//     await mongoose.disconnect();
//   }
// }

// checkDb();
