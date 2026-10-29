const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const dieDrawingSchema = new mongoose.Schema(
  {
    jobCardNo: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "JobSheetPreparation",
    },
    designer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    mode: {
      type: String,
    },
    reference: {
      type: String,
    },
    sendingDate: {
      type: Date,
      default: Date.now,
    },
    sendingTime: {
      type: String,
    },
    vendorName: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Vendor",
    },
    sendForApproval: {
      type: Boolean,
    },
    correctionInformation: {
      correctionRequire: {
        type: String,
      },
      information: [
        {
          date: {
            type: Date,
          },
          designerName: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
          },
          revisionNo: {
            type: Number,
          },
          reason: {
            type: String,
          },
          otherReason: {
            type: String,
          },
        },
      ],
      markAsFinalRevision: {
        type: Boolean,
        default: false,
      },
      receivedApprovalDate: {
        type: Date,
      },
      receivedTime: {
        type: String,
      },
      receivedDesinerName: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
    },
    approvalTime: {
      type: String,
    },
    correctionTime: {
      type: String,
    },
    dieDrawingStatus: {
      type: String,
    },
    previousStatus: {
      type: String,
    },
    status: {
      type: Number,
      required: true,
    },

    // ==========================================================
    // NEW: Send Plate to Vendor Workflow (Phase 1)
    // ==========================================================

    // Dropdown: "Yes" / "No" — controls whether the Send Plate section shows
    sendPlate: {
      type: String,
      enum: ["Yes", "No"],
      default: "No",
    },

    // Free text "Requirements" shown when sendPlate = Yes
    plateRequirements: {
      type: String,
    },

    // Who should receive the plate email
    emailRecipients: {
      sendToManual: { type: Boolean, default: false },
      sendToVendor: { type: Boolean, default: false },
      manualEmail: { type: String },
    },

    // The CDR/PDF/ZIP file that gets sent to the vendor
    plateFileUrl: {
      type: String,
    },

    // Unique token used in the tracking link: /plate/download/:id/:token
    plateToken: {
      type: String,
      index: true,
    },

    // The Message-ID we set when sending the email — used in Phase 2 to
    // reliably match the vendor's reply via In-Reply-To/References headers
    // instead of fragile subject-line matching.
    plateMessageId: {
      type: String,
    },

    // Overall workflow status
    plateStatus: {
      type: String,
      enum: [
        "Not Sent",
        "Sent to Vendor",
        "Viewed",
        "Vendor Response Received",
        "Need Corrections",
        "Approved",
        "Rejected",
      ],
      default: "Not Sent",
    },

    // Timestamps for each stage of the workflow
    plateTimestamps: {
      sentDate: { type: Date },
      viewedDate: { type: Date },
      vendorResponseDate: { type: Date },
      correctionDate: { type: Date },
      approvalRejectionDate: { type: Date },
    },

    // Designer's correction comments (latest round — history lives in plateLogs)
    designerCorrectionComments: {
      type: String,
    },

    // Full audit trail of everything that happens in the vendor workflow.
    // Never overwritten — every action pushes a new entry. This is what
    // makes the workflow "traceable from start to end" (requirement).
    plateLogs: [
      {
        action: { type: String, required: true }, // e.g. "Sent to Vendor", "Viewed", "Vendor Response Received", "Need Corrections", "Approved", "Rejected"
        performedByRole: { type: String, enum: ["Designer", "Vendor", "System"] },
        performedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" }, // null when role = Vendor/System
        performedByName: { type: String }, // e.g. actual Vendor name from Vendor Master (since Vendor has no User login)
        comments: { type: String },
        fileUrl: { type: String },
        token: { type: String },
        timestamp: { type: Date, default: Date.now },
      },
    ],

    // Each time the vendor sends back a file/comments, a new entry is added
    // here (supports multiple rounds of corrections).
    vendorResponses: [
      {
        fileUrl: { type: String },
        comments: { type: String },
        emailFrom: { type: String },
        emailMessageId: { type: String },
        receivedAt: { type: Date, default: Date.now },
      },
    ],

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

dieDrawingSchema.index({ status: 1, createdAt: -1 });
dieDrawingSchema.index({ status: 1, updatedAt: -1 });
dieDrawingSchema.index({ artWorkId: 1, status: 1 });

// Process records of a job sheet
dieDrawingSchema.index({ jobCardNo: 1 });

dieDrawingSchema.plugin(auditPlugin, { modelName: "DieDrawing" });

module.exports = mongoose.model("DieDrawing", dieDrawingSchema);
