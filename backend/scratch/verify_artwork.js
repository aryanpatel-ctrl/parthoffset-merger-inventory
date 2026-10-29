const mongoose = require('mongoose');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

const ArtWorkSchema = new mongoose.Schema({}, { strict: false });
const ArtWork = mongoose.model('ArtWork', ArtWorkSchema, 'artworks');

async function checkId() {
  try {
    await mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/development1');
    console.log('Connected to DB');
    
    const id = '6a059a53a49e837eee791bce';
    const artWork = await ArtWork.findById(id);
    
    if (artWork) {
      console.log('FOUND ARTWORK:');
      console.log(JSON.stringify(artWork, null, 2));
    } else {
      console.log('ARTWORK NOT FOUND with ID:', id);
      
      // Try finding any artwork to see what the IDs look like
      const any = await ArtWork.findOne();
      if (any) {
        console.log('Sample Artwork ID:', any._id);
      } else {
        console.log('No artworks in collection at all!');
      }
    }
  } catch (err) {
    console.error('Error:', err);
  } finally {
    await mongoose.connection.close();
  }
}

checkId();
// restored

