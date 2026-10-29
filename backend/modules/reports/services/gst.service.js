const { getCaptcha, getGSTDetails } = require('../../../utils/gstApi');

class GstService {
  /**
   * Get CAPTCHA for GST verification
   */
  async getCaptcha() {
    const result = await getCaptcha();
    if (!result.status) {
      const error = new Error(result.message || 'Failed to get CAPTCHA');
      error.statusCode = 500;
      error.errorBody = result.errorBody || null;
      throw error;
    }
    return result;
  }

  /**
   * Get GST details for a given GSTIN
   */
  async getGSTDetails(sessionId, gstin, captcha) {
    if (!sessionId || !gstin || !captcha) {
      const error = new Error('Missing required fields: sessionId, gstin, captcha');
      error.statusCode = 400;
      throw error;
    }

    const result = await getGSTDetails(sessionId, gstin, captcha);
    if (!result.status) {
      const error = new Error(result.message || 'Failed to get GST details');
      error.statusCode = 500;
      throw error;
    }
    return result;
  }
}

module.exports = new GstService();
