/**
 * Notifications whose recipient is missing (or an ObjectId) get the user named in their createdBy (first 200).
 *   node scripts/repair-notifications-recipient.js                          dry run: lists what it would change
 *   node scripts/repair-notifications-recipient.js --apply --confirm=<db>   writes
 * The connection comes from MONGO_URI (and MONGO_DB_NAME, if set) in backend/.env, as for the server (scriptDb.js).
 */
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { connectScriptDb, failScript } = require('./scriptDb');
const Notification = require('../modules/notification/models/notification.model');
const { User } = require('../core/models');

async function run() {
  const { apply, applyFlags } = await connectScriptDb();

  const notifications = await Notification.find({
    $or: [
      { recipientUserId: null },
      { recipientUserId: { $exists: false } },
      { recipientUserId: { $type: 'objectId' } },
    ],
  }).limit(200).lean();

  console.log(`Found ${notifications.length} notifications to inspect`);

  let updated = 0;
  for (const notification of notifications) {
    const createdBy = typeof notification.createdBy === 'string' ? notification.createdBy.trim() : '';
    if (!createdBy) continue;

    const userQuery = {
      $or: [
        { name: createdBy },
        { userName: createdBy },
        { email: createdBy },
      ],
      status: 1,
    };

    if (/^[0-9a-fA-F]{24}$/.test(createdBy)) {
      userQuery.$or.unshift({ _id: createdBy });
    }

    const user = await User.findOne(userQuery);

    if (!user) continue;

    const currentRecipient = notification.recipientUserId ? notification.recipientUserId.toString() : null;
    const targetRecipient = user._id.toString();

    if (currentRecipient === targetRecipient) continue;

    // Written only with --apply
    if (apply) {
      await Notification.updateOne(
        { _id: notification._id },
        { $set: { recipientUserId: user._id } }
      );
    }
    updated += 1;
    console.log(`${apply ? 'Updated' : 'Would update'} ${notification._id} -> ${targetRecipient}`);
  }

  console.log(`${apply ? 'Updated' : 'Would update'} ${updated} notifications`);
  if (!apply) console.log(`Dry run. Add ${applyFlags} to write.`);
  process.exit(0);
}

run().catch((err) => failScript(err));
