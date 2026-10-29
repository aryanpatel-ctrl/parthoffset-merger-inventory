const mongoose = require('mongoose');
const Product = require('../modules/master/models/product.model');
const ProductService = require('../modules/master/services/product.service');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

async function run() {
  const uri = process.env.MONGO_URI || 'mongodb://localhost:27017/development2';
  await mongoose.connect(uri);

  const query = { limit: '500' };
  const result = await ProductService.getAll(query);
  console.log('Result total data length:', result.data.length);
  console.log('Pagination info:', result.pagination);
  console.log('Sample data (first 5):', result.data.slice(0, 5).map(p => ({
    id: p._id,
    productName: p.productName,
    category: p.category,
    status: p.status
  })));

  process.exit(0);
}
run().catch(console.error);
// restored

