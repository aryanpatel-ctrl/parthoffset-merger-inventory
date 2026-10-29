require('dotenv').config({ path: require('path').resolve(__dirname, '.env') });
const config = require('./config');

async function run() {
  await config.connectDB();
  const Product = require('./modules/master/models').Product;
  const zephyr = await Product.findById('69a928f01ba6c9cbbbb96a4f').lean();
  console.log('ZEPHYR PRODUCT FULL DOC:', zephyr);

  const noCodeProducts = await Product.find({ $or: [{ productCode: { $exists: false } }, { productCode: null }, { productCode: '' }] }).select('productName category').lean();
  console.log('PRODUCTS WITHOUT PRODUCTCODE COUNT:', noCodeProducts.length, noCodeProducts.slice(0, 10));

  await config.disconnectDB();
}

run().catch(console.error);
