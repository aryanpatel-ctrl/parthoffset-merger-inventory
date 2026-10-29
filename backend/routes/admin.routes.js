const AdminRouter = require("express").Router();
const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const { isSecretPath } = require("../core/services/base.service");
const {
  isModuleEnabled,
  validateDependencies,
  printModuleStatus,
  moduleExists
} = require("../config/modules.config");

// Print module status on startup
printModuleStatus();

// Validate module dependencies (warnings only, doesn't block startup)
const { valid, errors, warnings } = validateDependencies();
if (warnings && warnings.length > 0) {
  console.warn("⚠️  Module dependency warnings:");
  warnings.forEach(w => console.warn(`   - ${w}`));
}
if (!valid) {
  console.error("❌ Critical module errors:", errors);
  process.exit(1);
}

// ============================================
// CORE UTILITIES (Always loaded)
// ============================================
const uploadRouter = require("../utils/upload");
AdminRouter.use("/upload", uploadRouter);

const { cacheMiddleware, autoInvalidateCache } = require("../middlewares/cache.middleware");
AdminRouter.use(autoInvalidateCache);

// ============================================
// AUTH MODULE (Part of core - always loaded)
// ============================================
const { userRoutes, roleRoutes, permissionRoutes } = require("../modules/auth/routes");
AdminRouter.use("/user", userRoutes);
AdminRouter.use("/permission", cacheMiddleware(300), permissionRoutes);
AdminRouter.use("/role", cacheMiddleware(300), roleRoutes);

// ============================================
// DYNAMIC MODULE LOADING
// ============================================

// MASTER MODULE
if (isModuleEnabled("master")) {
  console.log("Loading module: master");
  const masterRoutes = [
    { path: "/department", route: "department.routes" },
    { path: "/designation", route: "designation.routes" },
    { path: "/supplier", route: "supplier.routes" },
    { path: "/vendor", route: "vendor.routes" },
    { path: "/client", route: "client.routes" },
    { path: "/product", route: "product.routes" },
    { path: "/machine", route: "machine.routes" },
    { path: "/order-mode", route: "orderMode.routes" },
    { path: "/paper-type", route: "paperType.routes" },
    { path: "/category", route: "category.routes" },
    { path: "/paper", route: "paper.routes" },
    { path: "/ink-and-chemical", route: "inkAndChemical.routes" },
    { path: "/offset-die", route: "offsetDie.routes" },
    { path: "/emboss-block", route: "embossBlock.routes" },
    { path: "/foils-block", route: "foilsBlock.routes" },
    { path: "/coating", route: "coating.routes" },
    { path: "/lamination", route: "lamination.routes" },
    { path: "/pesting", route: "pesting.routes" },
    { path: "/binding", route: "binding.routes" },
    { path: "/location", route: "location.routes" },
  ];

  masterRoutes.forEach(({ path: routePath, route }) => {
    try {
      const router = require(`../modules/master/routes/${route}`);
      AdminRouter.use(routePath, router);
    } catch (err) {
      console.warn(`Failed to load master route: ${route}`, err.message);
    }
  });
}

// ORDER MODULE
if (isModuleEnabled("order")) {
  console.log("Loading module: order");
  try {
    AdminRouter.use("/order-received", require("../modules/order/routes/orderReceived.routes"));
    AdminRouter.use("/sales-order-booking", require("../modules/order/routes/salesOrderBooking.routes"));
  } catch (err) {
    console.warn("Failed to load order module:", err.message);
  }
}

// PRODUCTION MODULE
if (isModuleEnabled("production")) {
  console.log("Loading module: production");
  try {
    AdminRouter.use("/art-work", require("../modules/production/routes/artWork.routes"));
    AdminRouter.use("/job-sheet-preparation", require("../modules/production/routes/jobSheetPreparation.routes"));
  } catch (err) {
    console.warn("Failed to load production module:", err.message);
  }
}

// PROCESS APPROVAL MODULE
if (isModuleEnabled("process_approval")) {
  console.log("Loading module: process_approval");
  try {
    AdminRouter.use("/foils", require("../modules/process_approval/routes/foils.routes"));
    AdminRouter.use("/emboss", require("../modules/process_approval/routes/emboss.routes"));
    AdminRouter.use("/die-drawing", require("../modules/process_approval/routes/dieDrawing.routes"));
    AdminRouter.use("/printing-plate", require("../modules/process_approval/routes/printingPlate.routes"));
    AdminRouter.use("/coating-plate", require("../modules/process_approval/routes/coatingPlate.routes"));
    AdminRouter.use("/job-card-generate", require("../modules/process_approval/routes/jobCardGenerate.routes"));
  } catch (err) {
    console.warn("Failed to load process_approval module:", err.message);
  }
}

// REPORTS MODULE
if (isModuleEnabled("reports")) {
  console.log("Loading module: reports");
  try {
    const reportsRouter = require("../modules/reports/routes/reports.routes");
    const gstRouter = require("../modules/reports/routes/gst.routes");
    AdminRouter.use("/reports", reportsRouter);
    AdminRouter.use("/gst", gstRouter);

    // Backward compatible report routes
    const reportsController = require("../modules/reports/controllers/reports.controller");
    AdminRouter.get("/order-received-download/order-received", reportsController.orderReceivedReport);
    AdminRouter.get("/sales-order-booking-report/sales-order-booking-download", reportsController.salesOrderBookingReport);
    AdminRouter.get("/report-artwork/artwork", reportsController.artWorkReport);
    AdminRouter.get("/report-foils/foils", reportsController.foilsReport);
    AdminRouter.get("/report-emboss/emboss", reportsController.embossReport);
    AdminRouter.get("/report-die-drawing/die-drawing", reportsController.dieDrawingReport);
    AdminRouter.get("/report-printing-plate/printing-plate", reportsController.printingPlateReport);
    AdminRouter.get("/report-coating-plate/coating-plate", reportsController.coatingPlateReport);
    AdminRouter.get("/report-jobsheet/job-sheet", reportsController.jobSheetReport);
    AdminRouter.get("/report-jobcard/job-card", reportsController.jobCardReport);
    AdminRouter.get("/report-pending-qty/pending-qty", reportsController.pendingQtyList);
    AdminRouter.get("/report-pending-qty/pending-qty-download",  reportsController.pendingQtyDownload);
    AdminRouter.post("/report-pending-qty/set-pending-zero", reportsController.setPendingQtyZero);
    AdminRouter.get("/report-product-progress/list", reportsController.productWiseProgressList);
    AdminRouter.get("/report-product-progress/job-card-track", reportsController.jobCardProcessTrack);
  } catch (err) {
    console.warn("Failed to load reports module:", err.message);
  }
}

// DASHBOARD MODULE
if (isModuleEnabled("dashboard")) {
  console.log("Loading module: dashboard");
  try {
    AdminRouter.use("/dashboard", require("../modules/dashboard/routes/dashboard.routes"));
  } catch (err) {
    console.warn("Failed to load dashboard module:", err.message);
  }
}

// AUDIT MODULE
if (isModuleEnabled("audit")) {
  console.log("Loading module: audit");
  try {
    AdminRouter.use("/audit-logs", require("../modules/audit/routes/auditLog.routes"));
  } catch (err) {
    console.warn("Failed to load audit module:", err.message);
  }
}

// NOTIFICATION MODULE
if (isModuleEnabled("notification")) {
  console.log("Loading module: notification");
  try {
    AdminRouter.use("/notification", require("../modules/notification/routes/notification.routes"));
  } catch (err) {
    console.warn("Failed to load notification module:", err.message);
  }
}

// INVENTORY MODULE
if (isModuleEnabled("inventory")) {
  console.log("Loading module: inventory");
  try {
    AdminRouter.use("/inventory", require("../modules/inventory/routes"));
  } catch (err) {
    console.warn("Failed to load inventory module:", err.message);
  }
}

// MANUFACTURING MODULE
if (isModuleEnabled("manufacturing")) {
  console.log("Loading module: manufacturing");
  try {
    AdminRouter.use("/manufacturing", require("../modules/manufacturing/routes"));
  } catch (err) {
    console.warn("Failed to load manufacturing module:", err.message);
  }
}

// SHIPPING LABEL MODULE
try {
  AdminRouter.use("/shipping-label", cacheMiddleware(300), require("../modules/shippingLabel/routes/shippingLabel.routes"));
} catch (err) {
  console.warn("Failed to load shipping label module:", err.message);
}

// DISPATCH MODULE
try {
  AdminRouter.use("/dispatch", require("../modules/dispatch/routes/dispatch.routes"));
} catch (err) {
  console.warn("Failed to load dispatch module:", err.message);
}

// ============================================
// SHARED UTILITIES
// ============================================

// Map of common frontend collection names to backend model names
const CollectionToModel = {
  vendors: "Vendor",
  users: "User",
  permissions: "Permission",
  roles: "Role",
  clients: "Client",
  products: "Product",
  orderReceived: "OrderReceived",
  paper: "Paper",
  machines: "Machine",
  departments: "Department",
  designations: "Designation",
  categories: "Category",
  category: "Category",
  inkAndChemicals: "InkAndChemical",
  offsetDies: "OffsetDie",
  embossBlocks: "EmbossBlock",
  foilsBlocks: "FoilsBlock",
  coatings: "Coating",
  laminations: "Lamination",
  pestings: "Pesting",
  salesOrderBooking: "SalesOrderBooking",
  bindings: "Binding",
  artWorks: "ArtWork",
  jobSheetPreparations: "JobSheetPreparation",
  supplier: "Supplier",
  papertypes: "PaperType",
  paperType: "PaperType",
  paperTypes: "PaperType",
};

AdminRouter.use((req, res, next) => {
  console.log(`[Admin Request] ${req.method} ${req.originalUrl}`);
  next();
});

/**
 * Endpoint to check if a field value already exists in a collection.
 * Used for frontend duplicate validation (onBlur).
 */
AdminRouter.post("/custom-api/existingField", async (req, res) => {
  try {
    const { collection, field, value, objectId } = req.body;

    if (!collection || !field || value === undefined || value === null || value === "") {
      const missing = [];
      if (!collection) missing.push("collection");
      if (!field) missing.push("field");
      if (value === undefined || value === null || value === "") missing.push("value");

      console.error(`[Validation Error] Missing: ${missing.join(", ")}`, req.body);
      return res.status(400).json({
        message: `Missing required parameters: ${missing.join(", ")}`,
        status: false,
        receivedBody: req.body,
      });
    }

    // Plain values only: an operator object ({ $regex: … }) as the value, or a secret field (password, tokens),
    // would turn this yes / no answer into a way to read other records
    if (typeof collection !== "string" || typeof field !== "string" || !/^[A-Za-z0-9_.]+$/.test(field)
      || isSecretPath(field) || typeof value === "object") {
      return res.status(400).json({ message: "Invalid parameters", status: false });
    }

    // Determine the model name
    const modelName =
      CollectionToModel[collection] || collection.charAt(0).toUpperCase() + collection.slice(1);

    let Model;
    try {
      Model = mongoose.model(modelName);
    } catch (e) {
      // Fallback: try to guess if it's plural or singular issue
      try {
        const singularName = modelName.endsWith("s") ? modelName.slice(0, -1) : modelName;
        Model = mongoose.model(singularName);
      } catch (e2) {
        console.error(`Model ${modelName} not found after fallback.`);
        return res.status(404).json({
          message: `Collection/Model ${modelName} not found.`,
          status: false,
        });
      }
    }

    // Build the query
    let queryValue = value;
    // Apply case-insensitive regex for string fields (ignoring ObjectIds)
    if (typeof value === 'string' && !(mongoose.Types.ObjectId.isValid(value) && String(new mongoose.Types.ObjectId(value)) === value)) {
      const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      queryValue = { $regex: new RegExp(`^${escapeRegex(value.trim())}$`, 'i') };
    }
    const query = { [field]: queryValue, status: { $ne: 2 } };

    // If updating, exclude the current object from the unique check
    if (objectId && mongoose.Types.ObjectId.isValid(objectId)) {
      query._id = { $ne: objectId };
    }

    const exists = await Model.findOne(query);

    if (exists) {
      return res.status(200).json({
        message: `${field} already exists in ${collection}`,
        status: false,
      });
    }

    return res.status(200).json({
      message: "Value is unique",
      status: true,
    });
  } 
  catch (error) {
    console.error("Error in existingField validation:", error);
    // res.status(500).json({
    //   message: "Error performing unique validation",
    //   status: false,
    //   error: error.message,
    // });
  }
});

// Final catch-all for AdminRouter
AdminRouter.use((req, res) => {
  console.error(`[Admin 404] Route Not Found: ${req.method} ${req.originalUrl}`);
  res.status(404).json({
    message: `Admin Route Not Found: ${req.method} ${req.originalUrl}`,
    status: false,
  });
});

module.exports = AdminRouter;
