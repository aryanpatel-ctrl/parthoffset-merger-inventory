require('dotenv').config();
const mongoose = require('mongoose');

async function fix() {
  await mongoose.connect(process.env.MONGO_URI);
  console.log('Connected to MongoDB');
  
  const db = mongoose.connection.db;
  const users = await db.collection('users').find({}).toArray();
  console.log('Users:', users.map(u => ({ id: u._id, name: u.name, userName: u.userName })));
  
  const adminUser = users.find(u => (u.name && u.name.toLowerCase().includes('admin')) || (u.userName && u.userName.toLowerCase().includes('admin'))) || users[0];
  const defaultAdminName = adminUser ? (adminUser.name || adminUser.userName || 'Test Admin') : 'Test Admin';
  console.log('Default Admin Name for repair:', defaultAdminName);

  // Get all collections in db
  const allCols = await db.listCollections().toArray();
  console.log('Collections in DB:', allCols.map(c => c.name));
  
  const processCols = allCols.map(c => c.name).filter(n => n.includes('foil') || n.includes('emboss') || n.includes('die') || n.includes('plate'));
  
  for (const colName of processCols) {
    const col = db.collection(colName);
    const docs = await col.find({ 'plateLogs.0': { $exists: true } }).toArray();
    for (const doc of docs) {
      let changed = false;
      const newLogs = doc.plateLogs.map(log => {
        if (!log.performedByName || log.performedByName === 'User') {
          changed = true;
          let targetName = defaultAdminName;
          if (log.performedBy) {
            const foundUser = users.find(u => String(u._id) === String(log.performedBy));
            if (foundUser) {
              targetName = foundUser.name || foundUser.userName || targetName;
            }
          }
          return { ...log, performedByName: targetName };
        }
        return log;
      });
      if (changed) {
        await col.updateOne({ _id: doc._id }, { $set: { plateLogs: newLogs } });
        console.log(`Successfully updated collection '${colName}' document ID: ${doc._id}`);
      }
    }
  }
  await mongoose.disconnect();
  console.log('Database repair complete!');
}

fix().catch(console.error);
