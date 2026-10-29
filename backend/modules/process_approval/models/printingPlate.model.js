const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const printingPlateSchema = new mongoose.Schema(
  {
    jobCardNo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "JobSheetPreparation",
    },
    salesOrderBookingId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SalesOrderBooking",
    },
    designerName: {
      type: String,
    },
    plateType: {
      type: String,
    },
    vendorName: {
      type: String,
    },
    printingPlateMachine: {
      type: String,
    },
    date: {
      type: Date,
    },
    printingFrontSide: {
      colors: {
        c: { type: Boolean, default: false },
        m: { type: Boolean, default: false },
        y: { type: Boolean, default: false },
        k: { type: Boolean, default: false },
        pantone: { type: Boolean, default: false },
      },
      pantoneInkCodes: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: "InkAndChemical",
        },
      ],
    },
    noOfFrontPlate: {
      type: Number,
    },
    printingBackSide: {
      colors: {
        c: { type: Boolean, default: false },
        m: { type: Boolean, default: false },
        y: { type: Boolean, default: false },
        k: { type: Boolean, default: false },
        pantone: { type: Boolean, default: false },
      },
      pantoneInkCodes: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: "InkAndChemical",
        },
      ],
    },
    noOfBackPlate: {
      type: Number,
    },
    extraPlate: {
      type: Boolean,
      default: false,
    },
    noOfExtraPlates: {
      type: Number,
      default: 0,
    },
    extraFrontSide: {
      colors: {
        c: { type: Boolean, default: false },
        m: { type: Boolean, default: false },
        y: { type: Boolean, default: false },
        k: { type: Boolean, default: false },
        pantone: { type: Boolean, default: false },
      },
      pantoneInkCodes: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: "InkAndChemical",
        },
      ],
    },
    extraBackSide: {
      colors: {
        c: { type: Boolean, default: false },
        m: { type: Boolean, default: false },
        y: { type: Boolean, default: false },
        k: { type: Boolean, default: false },
        pantone: { type: Boolean, default: false },
      },
      pantoneInkCodes: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: "InkAndChemical",
        },
      ],
    },
    extraPlateEntries: [
      {
        entryDesignerName: { type: String },
        entryDate: { type: Date },
        extraFrontSide: {
          colors: {
            c: { type: Boolean, default: false },
            m: { type: Boolean, default: false },
            y: { type: Boolean, default: false },
            k: { type: Boolean, default: false },
            pantone: { type: Boolean, default: false },
          },
          pantoneInkCodes: [
            {
              type: mongoose.Schema.Types.ObjectId,
              ref: "InkAndChemical",
            },
          ],
        },
        extraBackSide: {
          colors: {
            c: { type: Boolean, default: false },
            m: { type: Boolean, default: false },
            y: { type: Boolean, default: false },
            k: { type: Boolean, default: false },
            pantone: { type: Boolean, default: false },
          },
          pantoneInkCodes: [
            {
              type: mongoose.Schema.Types.ObjectId,
              ref: "InkAndChemical",
            },
          ],
        },
        extraPlateDetails: {
          front: {
            c: { type: String },
            m: { type: String },
            y: { type: String },
            k: { type: String },
          },
          back: {
            c: { type: String },
            m: { type: String },
            y: { type: String },
            k: { type: String },
          },
        },
        extraPlateColorReasons: {
          front: {
            c: { type: String },
            m: { type: String },
            y: { type: String },
            k: { type: String },
            pantone: { type: String },
          },
          back: {
            c: { type: String },
            m: { type: String },
            y: { type: String },
            k: { type: String },
            pantone: { type: String },
          },
        },
        createdAt: { type: Date, default: Date.now }
      }
    ],
    extraPlateReason: {
      type: String,
    },
    otherReason: {
      type: String,
    },
    extraPlateDate: {
      type: Date,
    },
    printingPlateStatus: {
      type: String,
    },
    previousStatus: {
      type: String,
    },
    sendPlate: {
      type: String,
      enum: ["Yes", "No"],
      default: "No",
    },
    plateStatus: {
      type: String,
      default: "Not Sent",
    },
    plateFileUrl: {
      type: String,
    },
    plateRequirements: {
      type: String,
    },
    emailRecipients: {
      sendToVendor: { type: Boolean, default: false },
      sendToManual: { type: Boolean, default: false },
      manualEmail: { type: String, trim: true },
    },
    plateLogs: [
      {
        action: { type: String, required: true },
        timestamp: { type: Date, default: Date.now },
        performedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        performedByName: { type: String },
        performedByRole: { type: String },
        comments: { type: String },
        fileUrl: { type: String },
        token: { type: String },
      },
    ],
    plateToken: {
      type: String,
    },
    plateMessageId: {
      type: String,
    },
    vendorResponses: [
      {
        fileUrl: { type: String },
        comments: { type: String },
        emailFrom: { type: String },
        emailMessageId: { type: String },
        receivedAt: { type: Date, default: Date.now },
      },
    ],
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
  { timestamps: true }
);

printingPlateSchema.index({ status: 1, createdAt: -1 });
printingPlateSchema.index({ status: 1, updatedAt: -1 });
printingPlateSchema.index({ artWorkId: 1, status: 1 });

printingPlateSchema.plugin(auditPlugin, { modelName: 'PrintingPlate' });

// Process records of a job sheet
printingPlateSchema.index({ jobCardNo: 1 });

module.exports = mongoose.model("PrintingPlate", printingPlateSchema);
