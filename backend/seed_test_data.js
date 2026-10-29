const mongoose = require('mongoose');
const bcrypt = require('bcrypt');

require('dotenv').config();
const { requireUri, confirmWipe } = require('./scripts/seedGuard');

// Connection string from backend/.env (never commit it in code)
const MONGO_URI = requireUri('SEED_MONGO_URI');

async function seedData() {
  confirmWipe(MONGO_URI);
  try {
    await mongoose.connect(MONGO_URI);
    console.log('Connected to test database');

    const db = mongoose.connection.db;

    // Drop indexes on collections that have unique constraints causing issues
    const collectionsToClean = ['permissions', 'roles', 'users', 'departments', 'designations',
                         'categories', 'papertypes', 'ordermodes', 'gsts', 'clients',
                         'vendors', 'products', 'counters', 'suppliers'];

    for (const coll of collectionsToClean) {
      try {
        await db.collection(coll).dropIndexes();
        await db.collection(coll).deleteMany({});
        console.log(`  Cleared ${coll}`);
      } catch (e) {
        // Collection might not exist, ignore
      }
    }
    console.log('✓ Cleared existing test data\n');

    // 1. Create Permissions (with all required fields)
    const modules = ['client', 'product', 'category', 'orderReceived', 'salesOrderBooking',
                     'artWork', 'vendor', 'user', 'role', 'permission', 'dashboard',
                     'jobSheetPreparation', 'deletelogs', 'paper', 'paperType', 'machine',
                     'coating', 'lamination', 'binding', 'pesting', 'foils', 'emboss',
                     'inkAndChemical', 'department', 'designation', 'orderMode', 'gst',
                     'dieDrawing', 'printingPlate', 'coatingPlate', 'foilsBlock', 'embossBlock',
                     'offsetDie', 'jobCardGenerate', 'supplier'];
    const actions = ['create', 'read', 'update', 'delete'];

    const permissionsData = [];
    let permId = 1;
    for (const mod of modules) {
      for (const action of actions) {
        const permName = `${mod}_${action}`;
        permissionsData.push({
          permissionId: permId++,
          permissionName: permName,
          permissionValue: permName,
          moduleName: mod,
          actionType: action,
          name: permName,
          value: permName,
          description: `${action} permission for ${mod}`,
          isActive: true,
          status: 1,
          createdAt: new Date(),
          updatedAt: new Date()
        });
      }
    }

    await db.collection('permissions').insertMany(permissionsData);
    console.log(`✓ Created ${permissionsData.length} permissions`);

    // 2. Create Admin Role
    const adminRole = {
      roleId: 1,
      roleName: 'Super Admin',
      permissions: permissionsData.map(p => p.permissionName),
      status: 1,
      createdAt: new Date(),
      updatedAt: new Date()
    };

    await db.collection('roles').insertOne(adminRole);
    console.log('✓ Created admin role');

    // 3. Create Admin User
    const hashedPassword = await bcrypt.hash('Test@123', 10);
    const adminUser = {
      name: 'Test Admin',
      email: 'admin@test.com',
      userName: 'testadmin',
      password: hashedPassword,
      number: '9876543210',
      roles: [adminRole],
      status: 1,
      tokenVersion: 0,
      createdAt: new Date(),
      updatedAt: new Date()
    };

    const userResult = await db.collection('users').insertOne(adminUser);
    const adminUserId = userResult.insertedId;
    console.log('✓ Created admin user');

    // 4. Create Department
    await db.collection('departments').insertOne({
      name: 'Production',
      status: 1,
      createdBy: adminUserId,
      updatedBy: adminUserId,
      createdAt: new Date(),
      updatedAt: new Date()
    });
    console.log('✓ Created department');

    // 5. Create Designation
    await db.collection('designations').insertOne({
      name: 'Manager',
      status: 1,
      createdBy: adminUserId,
      updatedBy: adminUserId,
      createdAt: new Date(),
      updatedAt: new Date()
    });
    console.log('✓ Created designation');

    // 6. Create Categories (allowed for OrderReceived: box, label, insert, brochure, catch cover)
    const categoriesData = [
      { name: 'Box' },
      { name: 'Label' },
      { name: 'Insert' },
      { name: 'Brochure' },
      { name: 'Catch Cover' }
    ];
    const categoryResult = await db.collection('categories').insertMany(
      categoriesData.map(c => ({
        ...c,
        status: 1,
        createdBy: adminUserId,
        updatedBy: adminUserId,
        createdAt: new Date(),
        updatedAt: new Date()
      }))
    );
    const categoryIds = Object.values(categoryResult.insertedIds);
    console.log('✓ Created categories');

    // 7. Create Paper Types
    const paperTypesData = [
      { name: 'Art Paper' },
      { name: 'Maplitho' },
      { name: 'Chromo Paper' }
    ];
    const paperTypeResult = await db.collection('papertypes').insertMany(
      paperTypesData.map(p => ({
        ...p,
        status: 1,
        createdBy: adminUserId,
        updatedBy: adminUserId,
        createdAt: new Date(),
        updatedAt: new Date()
      }))
    );
    const paperTypeIds = Object.values(paperTypeResult.insertedIds);
    console.log('✓ Created paper types');

    // 8. Create Order Modes
    const orderModesData = [
      { name: 'Email' },
      { name: 'Phone' },
      { name: 'WhatsApp' }
    ];
    const orderModeResult = await db.collection('ordermodes').insertMany(
      orderModesData.map(o => ({
        ...o,
        status: 1,
        createdBy: adminUserId,
        updatedBy: adminUserId,
        createdAt: new Date(),
        updatedAt: new Date()
      }))
    );
    const orderModeIds = Object.values(orderModeResult.insertedIds);
    console.log('✓ Created order modes');

    // 9. Create GST
    await db.collection('gsts').insertMany([
      { name: '5%', value: 5, status: 1, createdBy: adminUserId, createdAt: new Date(), updatedAt: new Date() },
      { name: '12%', value: 12, status: 1, createdBy: adminUserId, createdAt: new Date(), updatedAt: new Date() },
      { name: '18%', value: 18, status: 1, createdBy: adminUserId, createdAt: new Date(), updatedAt: new Date() }
    ]);
    console.log('✓ Created GST');

    // 10. Create Clients
    const clientsData = [
      {
        clientName: 'ABC Pharmaceuticals',
        mailingName: 'ABC Pharma',
        companyNumber: '9876543210',
        officeAddress: '123 Industrial Area, Mumbai',
        officeDist: 'Mumbai',
        officePincode: 400001,
        email: 'abc@pharma.com',
        pan: 'ABCDE1234F',
        gstNo: '27ABCDE1234F1Z5',
        isFactory: '0',
        isSameAddress: true
      },
      {
        clientName: 'XYZ Healthcare',
        mailingName: 'XYZ Health',
        companyNumber: '8765432109',
        officeAddress: '456 Business Park, Delhi',
        officeDist: 'Delhi',
        officePincode: 110001,
        email: 'xyz@health.com',
        pan: 'XYZAB5678G',
        gstNo: '07XYZAB5678G1Z8',
        isFactory: '1',
        isSameAddress: false
      }
    ];
    const clientResult = await db.collection('clients').insertMany(
      clientsData.map(c => ({
        ...c,
        status: 1,
        createdBy: adminUserId,
        updatedBy: adminUserId,
        createdAt: new Date(),
        updatedAt: new Date()
      }))
    );
    const clientIds = Object.values(clientResult.insertedIds);
    console.log('✓ Created clients');

    // 11. Create Vendors
    const vendorResult = await db.collection('vendors').insertOne({
      vendorName: 'Print Solutions',
      mailingName: 'Print Sol',
      companyNumber: '7654321098',
      officeAddress: '789 Vendor Street, Ahmedabad',
      officeDist: 'Ahmedabad',
      officePincode: 380001,
      email: 'vendor@print.com',
      pan: 'VNDPR9876H',
      gstNo: '24VNDPR9876H1Z2',
      status: 1,
      createdBy: adminUserId,
      updatedBy: adminUserId,
      createdAt: new Date(),
      updatedAt: new Date()
    });
    const vendorId = vendorResult.insertedId;
    console.log('✓ Created vendor');

    // 12. Create Suppliers
    const supplierResult = await db.collection('suppliers').insertOne({
      supplierName: 'Paper World',
      mailingName: 'Paper World Pvt Ltd',
      companyNumber: '6543210987',
      officeAddress: '100 Paper Lane, Surat',
      officeDist: 'Surat',
      officePincode: 395001,
      email: 'supplier@paperworld.com',
      pan: 'SPLPR1234J',
      gstNo: '24SPLPR1234J1Z0',
      status: 1,
      createdBy: adminUserId,
      updatedBy: adminUserId,
      createdAt: new Date(),
      updatedAt: new Date()
    });
    console.log('✓ Created supplier');

    // 13. Create Products
    const productsData = [
      { productName: 'Tablet Box 10x10', category: categoryIds[0], size: '10x10x5' },
      { productName: 'Syrup Label', category: categoryIds[1], size: '5x3' },
      { productName: 'Medicine Insert', category: categoryIds[2], size: 'A4' }
    ];
    const productResult = await db.collection('products').insertMany(
      productsData.map(p => ({
        ...p,
        status: 1,
        createdBy: adminUserId,
        updatedBy: adminUserId,
        createdAt: new Date(),
        updatedAt: new Date()
      }))
    );
    const productIds = Object.values(productResult.insertedIds);
    console.log('✓ Created products');

    // 14. Create Counters for auto-increment
    await db.collection('counters').insertMany([
      { _id: 'orderReceivedNo', seq: 0 },
      { _id: 'salesOrderBookingNo', seq: 0 },
      { _id: 'artWorkNo', seq: 0 },
      { _id: 'jobSheetNo', seq: 0 }
    ]);
    console.log('✓ Created counters');

    console.log('\n========================================');
    console.log('✅ Test data seeded successfully!');
    console.log('========================================');
    console.log('\n📋 Login credentials:');
    console.log('   Username: testadmin');
    console.log('   Password: Test@123');
    console.log('\n📦 Data created:');
    console.log(`   - ${permissionsData.length} Permissions`);
    console.log('   - 1 Admin Role (Super Admin)');
    console.log('   - 1 Admin User');
    console.log('   - 1 Department');
    console.log('   - 1 Designation');
    console.log('   - 5 Categories');
    console.log('   - 3 Paper Types');
    console.log('   - 3 Order Modes');
    console.log('   - 3 GST rates');
    console.log('   - 2 Clients');
    console.log('   - 1 Vendor');
    console.log('   - 1 Supplier');
    console.log('   - 3 Products');

    console.log('\n📝 IDs for testing:');
    console.log('   Category (Box):', categoryIds[0].toString());
    console.log('   PaperType (Art Paper):', paperTypeIds[0].toString());
    console.log('   OrderMode (Email):', orderModeIds[0].toString());
    console.log('   Client (ABC Pharma):', clientIds[0].toString());
    console.log('   Product (Tablet Box):', productIds[0].toString());

    await mongoose.connection.close();
    process.exit(0);
  } catch (error) {
    console.error('Error:', error);
    process.exit(1);
  }
}

seedData();
