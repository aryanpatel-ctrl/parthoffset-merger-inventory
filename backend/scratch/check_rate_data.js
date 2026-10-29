require("dotenv").config({ path: require("path").resolve(__dirname, "../.env") });
const mongoose = require("mongoose");
const connectDB = require("../db/connect");

async function checkAllAuditLogs() {
  await connectDB(2);
  const db = mongoose.connection.db;

  const distinctModels = await db.collection("auditlogs").distinct("modelName");
  console.log("Distinct modelNames in auditlogs:", distinctModels);

  const sample = await db.collection("auditlogs").find({}).sort({ createdAt: -1 }).limit(5).toArray();
  console.log("Recent audit logs sample:", JSON.stringify(sample, null, 2));

  await mongoose.disconnect();
}

checkAllAuditLogs().catch(console.error);
