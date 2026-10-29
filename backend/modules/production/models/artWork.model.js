const mongoose = require("mongoose");
const auditPlugin = require("../../../utils/auditPlugin");

const batchSchema = new mongoose.Schema({
  batchName: {
    type: String,
  },
  qty: {
    type: Number,
    required: true,
  },
  mfgDate: {
    type: Date,
  },
  expDate: {
    type: Date,
  },
});

const artWorkSchema = new mongoose.Schema(
  {
    artWorkNo: {
      type: String,
    },
    sobNo: {
      type: String,
    },
    date: {
      type: Date,
    },
    orderMode: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "OrderMode",
    },
    poNo: {
      type: String,
    },
    poDate: {
      type: Date,
    },
    client: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Client",
    },
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
    },
    category: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Category",
    },
    paperType: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "PaperType",
    },
    gsm: {
      type: Number,
    },
    totalQuantity: {
      type: Number,
    },
    artWork: {
      type: String,
    },
    artWorkNumber: {
      type: String,
      maxlength: [20, "maximum 20 characters allowed"],
    },
    clientArtWorkNumber: {
      type: String,
      maxlength: [50, "maximum 50 characters allowed"],
    },
    reference: {
      type: String,
      maxlength: [100, "maximum 100 characters allowed"],
    },
    batches: [batchSchema],
    sendForApproval: {
      status: {
        type: String,
      },
      email: {
        type: String,
        lowercase: true,
        trim: true,
      },
      viewerEmails: {
        type: [String],
        default: [],
      },
      designerName: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
      dateAndTime: {
        type: Date,
      },
      date: {
        type: Date,
      },
      googleDriveLink: {
        type: String,
      },
      googleDriveLinks: {
        type: [String],
        default: [],
      },
      artworkPages: {
        type: [
          {
            pageNumber: Number,
            imageUrl: String
          }
        ],
        default: []
      },
      threadMessageId: {
        type: String,
      },
      internalThreadMessageId: {
        type: String,
      },
      clientThreadIndex: {
        type: String,
      },
      internalThreadIndex: {
        type: String,
      },
      isAttachmentRequired: {
        type: Boolean,
        default: false,
      },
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
            maxlength: [500, "maximum 500 characters allowed"],
          },
          otherReason: {
            type: String,
            maxlength: [100, "maximum 100 characters allowed"],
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
      receivedDesinerName: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
    },
    extraNotes: {
      type: String,
      maxlength: [500, "maximum 500 characters allowed"],
    },
    comment: {
      type: String,
      maxlength: [1000, "maximum 1000 characters allowed"],
    },
    artWorkStatus: {
      type: String,
    },
    notificationStatus: {
      type: String,
      enum: ["Unread", "Read"],
      default: "Unread",
    },
    nvz: {
      type: [String],
      enum: ["No", "Batch No", "Side Pesting", "Bottom Pesting", "Flap Overseal", "Other"],
      default: [],
    },
    otherNvz: {
      type: String,
      maxlength: [100, "maximum 100 characters allowed"],
      default: "",
    },
    artworkImage: {
      type: String,
      default: "",
    },
    versions: [
      {
        versionNumber: { type: Number },
        artworkImage: { type: String },
        googleDriveLink: { type: String },
        approvalToken: { type: String }, // Keep for backward compatibility
        approvalTokens: {
          type: [
            {
              token: { type: String },
              recipientType: { type: String, enum: ["client", "artwork", "viewer"] },
              recipientEmail: { type: String },
              approvalSessions: {
                mobile: {
                  sessionId: { type: String, default: "" },
                  createdAt: { type: Date },
                },
                desktop: {
                  sessionId: { type: String, default: "" },
                  createdAt: { type: Date },
                },
              },
            }
          ],
          default: []
        },
        approvalSessions: {
          mobile: {
            sessionId: { type: String, default: "" },
            createdAt: { type: Date },
          },
          desktop: {
            sessionId: { type: String, default: "" },
            createdAt: { type: Date },
          },
        },
        designerName: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
        },
        actualDesignerName: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
        },
        sentAt: { type: Date, default: Date.now },
        clientDecision: {
          type: String,
          enum: ["Approve", "Approved", "Reject", "Rejected", "Need Correction", "Pending"], // CHANGED
          default: "Pending",
        },
        clientNotes: { type: String },
        clientAnnotations: { type: [String], default: [] }, // Store drawing data for each image
        clientAttachments: { type: [String], default: [] }, // Store reference files uploaded by client
        isAttachmentRequired: { type: Boolean, default: false },
        googleDriveLinks: { type: [String], default: [] }, // Store the links for this version
        artworkPages: {
          type: [
            {
              pageNumber: Number,
              imageUrl: String
            }
          ],
          default: []
        },
        clientName: { type: String },
        decisionAt: { type: Date },
      },
    ],
    currentVersion: {
      type: Number,
      default: 1,
    },
    reminders: [
      {
        reminderNumber: { type: Number, required: true },
        versionNumber: { type: Number, default: 1 },
        status: { type: String, enum: ["Pending", "Sent"], default: "Pending" },
        sentAt: { type: Date },
        sentBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        designerName: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        actualDesignerName: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        recipients: { type: [String], default: [] },
      },
    ],
    reminderLogs: [
      {
        reminderNumber: { type: Number, required: true },
        versionNumber: { type: Number, default: 1 },
        sentAt: { type: Date, default: Date.now },
        sentBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        designerName: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        actualDesignerName: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        recipients: { type: [String], default: [] },
      },
    ],
    salesOrderBookingId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "SalesOrderBooking",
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
    isApprovalCancelled: {
      type: Boolean,
      default: false,
    },
    cancelReason: {
      type: String,
      default: "",
    },
    cancellationLogs: [
      {
        cancelledBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
        },
        cancelledAt: {
          type: Date,
          default: Date.now,
        },
        reasons: {
          type: [String],
          default: [],
        },
        otherReason: {
          type: String,
          default: "",
        },
        previousStatus: {
          type: String,
          default: "approved",
        },
        newStatus: {
          type: String,
          default: "approval_pending",
        },
        versionNumber: {
          type: Number,
        },
      },
    ],
  },
  {
    timestamps: true,
  }
);

artWorkSchema.index({ category: 1, paperType: 1, status: 1 });
artWorkSchema.index({ paperType: 1, status: 1 });
artWorkSchema.index({ category: 1, status: 1 });
artWorkSchema.index({ status: 1, createdAt: -1 });

artWorkSchema.plugin(auditPlugin, { modelName: 'ArtWork' });

// Pre-save hook: auto-populate artWorkNumber from SalesOrderBooking and keep clientArtWorkNumber empty initially
artWorkSchema.pre("save", async function (next) {
  if (this.isNew) {
    if (this.salesOrderBookingId && !this.artWorkNumber) {
      try {
        const SalesOrderBooking = mongoose.model("SalesOrderBooking");
        const sob = await SalesOrderBooking.findById(this.salesOrderBookingId);
        if (sob) {
          this.artWorkNumber = sob.artWorkNumber || "";
        }
      } catch (err) {
        console.error("Error fetching SalesOrderBooking in pre-save hook:", err);
      }
    }
    this.clientArtWorkNumber = "";
  }

  // Ensure artWorkStatus and currentVersion are synced with latest version decision
  if (this.versions && this.versions.length > 0) {
    const latestVer = this.versions[this.versions.length - 1];
    if (latestVer) {
      if (this.status === 2 || this.status === 3 || this.artWorkStatus === 'cancelled') {
        // Preserved when order cancelled / deleted
      } else if (this.correctionInformation?.markAsFinalRevision === true || this.markAsFinalRevision === true) {
        this.isApprovalCancelled = false;
        this.artWorkStatus = 'approved';
      } else {
        const lastCancel = this.cancellationLogs && this.cancellationLogs.length > 0
          ? this.cancellationLogs[this.cancellationLogs.length - 1]
          : null;
        const hasNewDecisionAfterCancel = lastCancel && latestVer.decisionAt && new Date(latestVer.decisionAt) > new Date(lastCancel.cancelledAt);
        const hasNewSendAfterCancel = lastCancel && latestVer.sentAt && new Date(latestVer.sentAt) > new Date(lastCancel.cancelledAt);

        if (hasNewDecisionAfterCancel) {
          this.isApprovalCancelled = false;
        }

        if (hasNewDecisionAfterCancel) {
          if (latestVer.clientDecision === 'Approve' || latestVer.clientDecision === 'Approved') {
            this.artWorkStatus = 'approved';
          } else if (latestVer.clientDecision === 'Reject' || latestVer.clientDecision === 'Rejected') {
            this.artWorkStatus = 'rejected';
          } else if (latestVer.clientDecision === 'Need Correction') {
            this.artWorkStatus = 'correction_required';
          }
        } else if (lastCancel && lastCancel.newStatus === 'pending' && !hasNewSendAfterCancel) {
          this.isApprovalCancelled = false;
          this.artWorkStatus = 'pending';
        } else if (this.isApprovalCancelled || (lastCancel && lastCancel.newStatus === 'approval_pending')) {
          this.artWorkStatus = 'approval_pending';
        } else if (this.artWorkStatus === 'pending') {
          // Preserved when cancelled from approval_pending to pending
        } else if (latestVer.clientDecision === 'Approve' || latestVer.clientDecision === 'Approved') {
          this.artWorkStatus = 'approved';
        } else if (latestVer.clientDecision === 'Reject' || latestVer.clientDecision === 'Rejected') {
          this.artWorkStatus = 'rejected';
        } else if (latestVer.clientDecision === 'Need Correction') {
          this.artWorkStatus = 'correction_required';
        } else if (latestVer.sentAt && (latestVer.clientDecision === 'Pending' || !latestVer.clientDecision)) {
          this.artWorkStatus = 'approval_pending';
        }
      }
      if (latestVer.versionNumber) {
        this.currentVersion = latestVer.versionNumber;
      }
    }
  }

  next();
});

// Pre-findOneAndUpdate query hook: prevent external syncs (from SOB or OrderReceived) from overwriting clientArtWorkNumber
artWorkSchema.pre("findOneAndUpdate", function (next) {
  const query = this.getQuery();
  if (query && query.salesOrderBookingId) {
    const update = this.getUpdate();
    if (update) {
      if (update.clientArtWorkNumber !== undefined) {
        delete update.clientArtWorkNumber;
      }
      if (update.$set && update.$set.clientArtWorkNumber !== undefined) {
        delete update.$set.clientArtWorkNumber;
      }
      if (update.$unset && update.$unset.clientArtWorkNumber !== undefined) {
        delete update.$unset.clientArtWorkNumber;
      }
    }
  }
  next();
});

artWorkSchema.index({ status: 1, category: 1, paperType: 1, updatedAt: -1 });
artWorkSchema.index({ status: 1, artWorkStatus: 1, updatedAt: -1 });
artWorkSchema.index({ status: 1, artWorkStatus: 1, createdAt: -1 });
artWorkSchema.index({ status: 1, updatedAt: -1 });
artWorkSchema.index({ artWorkNumber: 1 });
artWorkSchema.index({ salesOrderBookingId: 1 });
artWorkSchema.index({ sobNo: 1, status: 1 });
// Artwork number is issued by a counter: unique among rows that are not deleted
artWorkSchema.index({ artWorkNo: 1 }, { unique: true, partialFilterExpression: { status: { $lt: 2 }, artWorkNo: { $gt: '' } }, name: 'artWorkNo_unique_not_deleted' });

const ArtWork = mongoose.model("ArtWork", artWorkSchema);
module.exports = ArtWork;





