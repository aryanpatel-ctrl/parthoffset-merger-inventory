/**
 * Order Module
 * Handles order received and sales order booking
 */

module.exports = {
  models: {
    OrderReceived: require('./models/orderReceived.model'),
    SalesOrderBooking: require('./models/salesOrderBooking.model'),
  },
  controllers: {
    orderReceivedController: require('./controllers/orderReceived.controller'),
    salesOrderBookingController: require('./controllers/salesOrderBooking.controller'),
  },
  services: {
    orderReceivedService: require('./services/orderReceived.service'),
    salesOrderBookingService: require('./services/salesOrderBooking.service'),
  },
};
