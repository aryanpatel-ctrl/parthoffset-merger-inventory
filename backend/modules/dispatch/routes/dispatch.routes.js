//dispatch.routes.js//

const express = require("express");
const router = express.Router();
const dispatchController = require("../controllers/dispatch.controller");

router.get("/", dispatchController.getAll);
router.post("/", dispatchController.create);
router.get("/:id", dispatchController.getById);
router.put("/:id", dispatchController.update);
router.delete("/:id", dispatchController.delete);

module.exports = router;
