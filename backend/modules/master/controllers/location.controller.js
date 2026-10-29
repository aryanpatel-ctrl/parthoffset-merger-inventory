const locationService = require('../services/location.service');

/**
 * Location Controller
 * Handles Pincode lookups and postal data normalization
 */
class LocationController {
  async getPincodeDetails(req, res) {
    try {
      const { pincode } = req.params;
      const result = await locationService.lookupPincode(pincode);

      return res.status(200).json({
        status: true,
        data: result,
      });
    } catch (error) {
      console.error('[LocationController] Error in getPincodeDetails:', error);
      // Graceful fallback response — never crash or return raw 500
      return res.status(200).json({
        status: true,
        data: {
          found: false,
          reason: 'error',
          pincode: req.params.pincode || '',
          message: 'An unexpected error occurred while resolving pincode.',
        },
      });
    }
  }
}

module.exports = new LocationController();
