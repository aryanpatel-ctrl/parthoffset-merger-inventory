require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
// The app's database (MONGO_DB_NAME applied; MONGO_URI alone is the cluster's default one), printed (scriptDb.js)
const { connectScriptDb, failScript } = require('./scriptDb');
let User;
try { User = require('../core/models').User; } catch (e) { User = require('../core/models/user.model'); }
const Notification = require('../modules/notification/models/notification.model');

async function run() {
  await connectScriptDb({ readOnly: true });

  const username = process.argv[2] || 'Umang';
  console.log('Looking up user by name:', username);

  const user = await User.findOne({ $or: [{ name: username }, { userName: username }, { email: username }] });
  if (!user) {
    console.log('User not found');
    process.exit(0);
  }

  console.log('User:', user._id.toString(), user.name, user.userName, user.email);

  const assignedCount = await Notification.countDocuments({ recipientUserId: user._id });
  const assignedSamples = await Notification.find({ recipientUserId: user._id }).limit(10).lean();

  const createdByMatchesCount = await Notification.countDocuments({ createdBy: { $in: [user.name, user.userName, user.email] } });
  const createdBySamples = await Notification.find({ createdBy: { $in: [user.name, user.userName, user.email] } }).limit(10).lean();

  console.log('Assigned count:', assignedCount);
  console.log('Assigned samples (up to 10):');
  assignedSamples.forEach(n => console.log(n._id.toString(), 'createdBy=', n.createdBy, 'recipientUserId=', n.recipientUserId));

  console.log('createdBy matches count:', createdByMatchesCount);
  createdBySamples.forEach(n => console.log(n._id.toString(), 'createdBy=', n.createdBy, 'recipientUserId=', n.recipientUserId));

  // Also list notifications with recipientUserId null and recent
  const nullRecipientCount = await Notification.countDocuments({ recipientUserId: null });
  console.log('Notifications with recipientUserId null:', nullRecipientCount);

  process.exit(0);
}

run().catch((err) => failScript(err));