/**
 * Notifications without a recipient get the designer of their artwork.
 *   node scripts/fix-old-notifications.js                          dry run: lists what it would fix
 *   node scripts/fix-old-notifications.js --apply --confirm=<db>   writes
 * The connection comes from MONGO_URI (and MONGO_DB_NAME, if set) in backend/.env, as for the server (scriptDb.js).
 */
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { connectScriptDb, failScript } = require('./scriptDb');
const Notification = require('../modules/notification/models/notification.model');
const ArtWork = require('../modules/production/models').ArtWork;

async function run() {
  const { apply, applyFlags } = await connectScriptDb();

  // Get all notifications where recipientUserId is null
  const notificationsToFix = await Notification.find({ recipientUserId: null }).populate('artWorkId');
  console.log('Found', notificationsToFix.length, 'notifications to fix');

  let fixedCount = 0;
  for (const notification of notificationsToFix) {
    const artWork = notification.artWorkId;
    if (!artWork) continue;

    // Try to find the designerName from the artwork
    let designerName = null;
    if (artWork.versions?.length > 0) {
      // Find the version that was created around the same time as the notification
      const latestVersion = artWork.versions[artWork.versions.length - 1];
      designerName = latestVersion.designerName || artWork.sendForApproval?.designerName;
    } else {
      designerName = artWork.sendForApproval?.designerName;
    }

    if (!designerName) continue;

    // Resolve designerName to an ID
    let recipientUserId = null;
    if (designerName._bsontype === 'ObjectId' || (typeof designerName === 'object' && designerName.toString && /^[0-9a-fA-F]{24}$/.test(designerName.toString()))) {
      recipientUserId = designerName.toString();
    } else if (typeof designerName === 'string' && /^[0-9a-fA-F]{24}$/.test(designerName)) {
      recipientUserId = designerName;
    } else if (designerName._id) {
      recipientUserId = designerName._id.toString();
    }

    if (recipientUserId) {
      // Update the notification (only with --apply)
      if (apply) {
        notification.recipientUserId = recipientUserId;
        await notification.save();
      }
      fixedCount++;
      console.log(apply ? 'Fixed notification' : 'Would fix notification', notification._id.toString(), 'for user', recipientUserId);
    }
  }

  console.log(apply ? 'Total fixed notifications:' : 'Notifications that would be fixed:', fixedCount);
  if (!apply) console.log(`Dry run. Add ${applyFlags} to write.`);
  process.exit(0);
}

run().catch((err) => failScript(err));
