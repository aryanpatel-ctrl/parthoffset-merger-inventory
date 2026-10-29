const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const bindingSchema = new mongoose.Schema({
  name: {
    type: String,
  },
  status: {
    type: Number,
    required: true,
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
  },
  updatedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
  }
},{
    timestamps: true,
});

bindingSchema.plugin(auditPlugin, { modelName: 'Binding' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
bindingSchema.index({ status: 1, updatedAt: -1 });

const Binding = mongoose.model("Binding", bindingSchema);
module.exports = Binding;