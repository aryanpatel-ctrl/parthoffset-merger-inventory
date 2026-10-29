const { Counter } = require("../core/models");
const mongoose = require("mongoose");

const generateSalesOrderNo = async () => {
  const SalesOrderBooking = mongoose.model("SalesOrderBooking");

  // 1. Find highest numeric sequence from existing DB records (e.g. "SOB-1459" -> 1459)
  const lastSobDocs = await SalesOrderBooking.find({ sobNo: { $regex: /^SOB-\d+$/i } })
    .select("sobNo")
    .lean();

  let maxNum = 0;
  if (Array.isArray(lastSobDocs)) {
    lastSobDocs.forEach((doc) => {
      if (doc && doc.sobNo) {
        const match = doc.sobNo.match(/^SOB-(\d+)$/i);
        if (match) {
          const num = parseInt(match[1], 10);
          if (!isNaN(num) && num > maxNum) {
            maxNum = num;
          }
        }
      }
    });
  }

  // 2. Get counter seq
  let counter = await Counter.findOne({ name: "salesOrderBooking" });
  let nextSeq = (counter?.seq || 0) + 1;

  if (nextSeq <= maxNum) {
    nextSeq = maxNum + 1;
  }

  // Update counter to nextSeq so it stays in sync
  await Counter.findOneAndUpdate(
    { name: "salesOrderBooking" },
    { $set: { seq: nextSeq } },
    { new: true, upsert: true }
  );

  return `SOB-${nextSeq}`;
};

module.exports = generateSalesOrderNo;