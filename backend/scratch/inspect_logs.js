const mongoose = require('mongoose');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

const AuditLogSchema = new mongoose.Schema({}, { strict: false });
const AuditLog = mongoose.model('AuditLog', AuditLogSchema, 'auditlogs');

async function inspect() {
  try {
    await mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/development1');
    console.log('Connected to DB');
    
    const logs = await AuditLog.find({ moduleName: 'DieDrawing' })
      .sort({ createdAt: -1 })
      .limit(5)
      .lean();
    
    console.log('--- LAST 5 ART WORK AUDIT LOGS ---');
    logs.forEach((log, index) => {
      console.log(`\n[Log #${index + 1}] ID: ${log._id}`);
      console.log(`Action: ${log.action}, Reason: ${log.reason}, User: ${log.userName}`);
      console.log(`Changed Fields in DB:`, log.changedFields);
      console.log(`Previous Data keys:`, log.previousData ? Object.keys(log.previousData) : null);
      console.log(`New Data keys:`, log.newData ? Object.keys(log.newData) : null);
      
      // Let's print the actual differences for debugging
      if (log.action === 'UPDATE' && log.previousData && log.newData) {
        console.log('Differences calculated from DB values:');
        const allKeys = new Set([...Object.keys(log.previousData), ...Object.keys(log.newData)]);
        allKeys.forEach(k => {
          if (JSON.stringify(log.previousData[k]) !== JSON.stringify(log.newData[k])) {
            console.log(`  - Key: ${k}`);
            console.log(`    Before:`, log.previousData[k]);
            console.log(`    After :`, log.newData[k]);
          }
        });
      }
    });
  } catch (err) {
    console.error('Error:', err);
  } finally {
    await mongoose.connection.close();
  }
}

inspect();
