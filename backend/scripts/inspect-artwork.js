/**
 * Debug one artwork: its ObjectId fields, then whether it saves with artWorkStatus 'pending'.
 *   node scripts/inspect-artwork.js                          dry run: schema validation only (nothing is written)
 *   node scripts/inspect-artwork.js --apply --confirm=<db>   really saves it
 * The connection comes from MONGO_URI (and MONGO_DB_NAME, if set) in backend/.env, as for the server (scriptDb.js);
 * config/database.js (used before) ignored MONGO_DB_NAME and dropped an index on connect.
 */
require('dotenv').config();
const { connectScriptDb, failScript } = require('./scriptDb');
const { ArtWork } = require('../modules/production/models');

(async () => {
  const { apply } = await connectScriptDb();
  const id = '6a38d020503a5037ddb9c7f6';
  const art = await ArtWork.findById(id);
  if (!art) {
    console.log('not found');
    process.exit(0);
  }

  const obj = art.toObject();
  const objectIdPaths = [];
  art.schema.eachPath((pathName, schemaType) => {
    if (schemaType.instance === 'ObjectID' || schemaType.instance === 'ObjectId') {
      objectIdPaths.push(pathName);
    }
  });

  console.log('ObjectId paths', objectIdPaths);

  for (const pathName of objectIdPaths) {
    const value = pathName.split('.').reduce((acc, part) => acc && acc[part], obj);
    if (value !== undefined && value !== null) {
      const stringValue = typeof value === 'object' ? value.toString() : String(value);
      console.log(pathName, '=>', stringValue);
    }
  }

  console.log('\nNested candidate values:');
  const inspect = (value, prefix = '') => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [k, v] of Object.entries(value)) {
        const next = `${prefix}${k}`;
        if (v && typeof v === 'object' && !Array.isArray(v) && v._id) {
          console.log(next, '=>', v._id.toString());
        } else if (typeof v === 'string') {
          console.log(next, '=>', v);
        } else if (Array.isArray(v)) {
          v.forEach((item, idx) => {
            if (item && typeof item === 'object') {
              inspect(item, `${next}[${idx}].`);
            } else if (typeof item === 'string') {
              console.log(`${next}[${idx}]`, '=>', item);
            }
          });
        }
      }
    }
  };
  inspect(obj);

  try {
    art.artWorkStatus = 'pending';
    // The save is the test; a dry run runs the schema's validation only (no save hooks), writing nothing
    if (apply) await art.save();
    else await art.validate();
    console.log(apply ? 'save ok' : 'validate ok (dry run: not saved)');
  } catch (e) {
    console.log('SAVE ERROR', e.name, e.message);
    console.log('PATH', e.path, 'VALUE', e.value);
    console.log(JSON.stringify(e.errors || {}, null, 2));
  }
  process.exit(0);
})().catch((e) => failScript(e));
