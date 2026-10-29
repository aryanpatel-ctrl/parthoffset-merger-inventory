require('dotenv').config();
const poller = require('./EmailPoller');
poller.checkInbox().then(() => {
  console.log("Check Inbox completed");
}).catch(err => {
  console.error(err);
});
