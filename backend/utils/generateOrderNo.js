const { Counter } = require("../core/models");
const mongoose = require("mongoose");

const generateOrderNo = async () => {
  const OrderReceived = mongoose.model("OrderReceived");

  // 1. Find highest numeric sequence from existing DB records (e.g. "OR-1362" -> 1362)
  const lastOrderDocs = await OrderReceived.find({ orderNo: { $regex: /^OR-\d+$/i } })
    .select("orderNo")
    .lean();

  let maxNum = 0;
  if (Array.isArray(lastOrderDocs)) {
    lastOrderDocs.forEach((doc) => {
      if (doc && doc.orderNo) {
        const match = doc.orderNo.match(/^OR-(\d+)$/i);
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
  let counter = await Counter.findOne({ name: "orderReceived" });
  let nextSeq = (counter?.seq || 0) + 1;

  if (nextSeq <= maxNum) {
    nextSeq = maxNum + 1;
  }

  // Update counter to nextSeq so it stays in sync
  await Counter.findOneAndUpdate(
    { name: "orderReceived" },
    { $set: { seq: nextSeq } },
    { new: true, upsert: true }
  );

  return `OR-${nextSeq}`;
};

module.exports = generateOrderNo;