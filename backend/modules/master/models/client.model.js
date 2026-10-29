const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const clientSchema = new mongoose.Schema(
  {
    clientCode: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      uppercase: true,
    },
    clientName: {
      type: String,
    },
    mailingName: {
      type: String,
    },
    companyNumber: {
      type: String,
    },
    officeAddress: {
      type: String,
    },
    officeCountry: {
      type: Object,
    },
    officeState: {
      type: Object,
    },
    officeCity: {
      type: Object,
    },
    officeDist: {
      type: String,
    },
    officePincode: {
      type: String,
    },
    factoryAddress: {
      type: String,
    },
    factoryCountry: {
      type: Object,
    },
    factoryState: {
      type: Object,
    },
    factoryCity: {
      type: Object,
    },
    factoryDist: {
      type: String,
    },
    factoryPincode: {
      type: String,
    },
    email: {
      type: String,
    },
    website: {
      type: String,
    },
    pan: {
      type: String,
    },
    gstNo: {
      type: String,
    },
    officeConcernPersonName: {
      type: String,
    },
    officeConcernPersonPhoneNo: {
      type: String,
    },
    officeConcernPersonEmail: {
      type: String,
    },
    factoryConcernPersonName: {
      type: String,
    },
    factoryConcernPersonPhoneNo: {
      type: String,
    },
    factoryConcernPersonEmail: {
      type: String,
    },
    concernPersonName: {
      type: String,
    },
    concernPersonPhoneNo: {
      type: String,
    },
    concernPersonEmail: {
      type: String,
    },
    isFactory: {
      type: String,
      default: "false",
    },
    isSameAddress: {
      type: Boolean,
      default: false,
    },
    addMoreFactories: {
      type: String,
      default: "false",
    },
    // Additional Factory Units (max 2)
    factoryUnits: {
      type: [
        {
          unitName: { type: String },
          address: { type: String },
          country: { type: Object },
          state: { type: Object },
          city: { type: Object },
          dist: { type: String },
          pincode: { type: String },
          concernPersonName: { type: String },
          concernPersonPhoneNo: { type: String },
          concernPersonEmail: { type: String },
        },
      ],
      default: [],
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
    },
  },
  {
    timestamps: true,
  }
);

clientSchema.plugin(auditPlugin, { modelName: 'Client' });

// List pages: deleted rows filtered by status, newest edited first (ListingLayout sends sort=-updatedAt)
clientSchema.index({ status: 1, updatedAt: -1 });

const Client = mongoose.model("Client", clientSchema);
module.exports = Client;
