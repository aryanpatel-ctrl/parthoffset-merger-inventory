const express = require('express');
const router = express.Router();
const gstController = require('../controllers/gst.controller');
const { validate } = require('../../../core/middlewares/validate.middleware');
const { getGSTDetailsSchema } = require('../../../validators/gst.validator');

router.get('/getCaptcha', gstController.getCaptcha);

router.post('/getGSTDetails',
  validate(getGSTDetailsSchema),
  gstController.getGSTDetails
);

module.exports = router;
