const express = require('express');
const router = express.Router();
const locationController = require('../controllers/location.controller');

/**
 * Route: GET /pincode/:pincode
 * Returns normalized postal location data for Indian pincode
 */
router.get('/pincode/:pincode', locationController.getPincodeDetails.bind(locationController));

module.exports = router;
