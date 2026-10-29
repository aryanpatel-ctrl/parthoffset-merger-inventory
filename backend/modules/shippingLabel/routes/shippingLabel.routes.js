const express = require('express');
const router = express.Router();
const shippingLabelController = require('../controllers/shippingLabel.controller');

router.get('/', shippingLabelController.getAll);
router.post('/', shippingLabelController.create);
router.get('/:id', shippingLabelController.getById);
router.put('/:id', shippingLabelController.update);
router.delete('/:id', shippingLabelController.delete);
router.get('/:id/download', shippingLabelController.downloadById);

module.exports = router;
