const mongoose = require('mongoose');
const bcrypt = require('bcrypt');

require('dotenv').config();
const { requireUri, confirmWipe } = require('./scripts/seedGuard');

// Connection string from backend/.env (never commit it in code)
const MONGO_URI = requireUri('SEED_MONGO_URI');

async function seedComprehensiveData() {
  confirmWipe(MONGO_URI);
  try {
    await mongoose.connect(MONGO_URI);
    console.log('Connected to test database\n');

    const db = mongoose.connection.db;

    // Clear all collections
    const collections = [
      'permissions', 'roles', 'users', 'departments', 'designations',
      'categories', 'papertypes', 'papers', 'machines', 'ordermodes',
      'gsts', 'clients', 'vendors', 'suppliers', 'products',
      'coatings', 'laminations', 'bindings', 'pestings', 'inkandchemicals',
      'offsetdies', 'orderreceiveds', 'salesorderbookings', 'artworks',
      'foilsblocks', 'embossblocks', 'foils', 'embosses', 'diedrawings',
      'printingplates', 'coatingplates', 'jobsheetpreparations',
      'jobcardgenerates', 'deletelogs', 'counters'
    ];

    console.log('🗑️  Clearing existing data...');
    for (const coll of collections) {
      try {
        await db.collection(coll).dropIndexes();
        await db.collection(coll).deleteMany({});
      } catch (e) { }
    }
    console.log('✓ Cleared all collections\n');

    // ============================================
    // 1. PERMISSIONS (Matching Frontend Expectations)
    // ============================================
    console.log('📋 Creating Permissions...');

    // Standard CRUD modules
    const modules = [
      'client', 'product', 'category', 'orderReceived', 'salesOrderBooking',
      'artWork', 'vendor', 'user', 'role', 'permission', 'dashboard',
      'jobSheetPreparation', 'deletelogs', 'paper', 'paperType', 'machine',
      'coating', 'lamination', 'binding', 'pesting', 'foils', 'emboss',
      'inkAndChemical', 'department', 'designation', 'orderMode', 'gst',
      'dieDrawing', 'printingPlate', 'coatingPlate', 'foilsBlock', 'embossBlock',
      'offsetDie', 'jobCardGenerate', 'supplier'
    ];
    const actions = ['create', 'read', 'update', 'delete'];

    const permissionsData = [];
    let permId = 1;

    // Standard CRUD permissions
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

    // ============================================
    // FRONTEND-SPECIFIC PERMISSIONS (from Admin.Routes.jsx)
    // These are the exact permission names the frontend checks
    // ============================================
    const frontendSpecificPermissions = [
      // Order Received (frontend uses lowercase "orderreceivedreport")
      'orderreceivedreport_create',
      'orderreceivedreport_read',
      'orderreceivedreport_update',
      'orderreceivedreport_delete',

      // Job Card Generate (frontend uses all lowercase)
      'jobcardgenerate_create',
      'jobcardgenerate_read',
      'jobcardgenerate_update',
      'jobcardgenerate_delete',

      // Report permissions (frontend-specific naming)
      'salesOrderBookingReport_read',
      'artWorkReport_read',
      'jobSheetPreparationReport_read',
      'foilsReport_read',
      'embossReport_read',
      'dieDrawingReport_read',
      'printingPlateReport_read',
      'coatingPlateReport_read',
      'pendingQtyReportUpdated_read',

      // Super Admin only
      'SUPER_ADMIN_ONLY'
    ];

    for (const permName of frontendSpecificPermissions) {
      // Extract module and action from permission name
      const parts = permName.split('_');
      const action = parts.pop(); // last part is action
      const moduleName = parts.join('_'); // rest is module

      permissionsData.push({
        permissionId: permId++,
        permissionName: permName,
        permissionValue: permName,
        moduleName: moduleName,
        actionType: action,
        name: permName,
        value: permName,
        description: `Frontend permission: ${permName}`,
        isActive: true,
        status: 1,
        createdAt: new Date(),
        updatedAt: new Date()
      });
    }

    await db.collection('permissions').insertMany(permissionsData);
    console.log(`   ✓ Created ${permissionsData.length} permissions (including frontend-specific)`);

    // ============================================
    // 2. DEPARTMENTS (5)
    // ============================================
    console.log('🏢 Creating Departments...');
    const departmentsData = [
      { name: 'Production' },
      { name: 'Sales' },
      { name: 'Design' },
      { name: 'Quality Control' },
      { name: 'Accounts' }
    ];
    const deptResult = await db.collection('departments').insertMany(
      departmentsData.map(d => ({
        ...d, status: 1, createdAt: new Date(), updatedAt: new Date()
      }))
    );
    const deptIds = Object.values(deptResult.insertedIds);
    console.log(`   ✓ Created ${departmentsData.length} departments`);

    // ============================================
    // 3. DESIGNATIONS (6)
    // ============================================
    console.log('👔 Creating Designations...');
    const designationsData = [
      { name: 'Manager' },
      { name: 'Supervisor' },
      { name: 'Operator' },
      { name: 'Executive' },
      { name: 'Assistant' },
      { name: 'Trainee' }
    ];
    const desigResult = await db.collection('designations').insertMany(
      designationsData.map(d => ({
        ...d, status: 1, createdAt: new Date(), updatedAt: new Date()
      }))
    );
    const desigIds = Object.values(desigResult.insertedIds);
    console.log(`   ✓ Created ${designationsData.length} designations`);

    // ============================================
    // 4. ROLES (4)
    // ============================================
    console.log('🔐 Creating Roles...');
    const rolesData = [
      {
        roleId: 1,
        roleName: 'Super Admin',
        permissions: permissionsData.map(p => p.permissionName),
        status: 1
      },
      {
        roleId: 2,
        roleName: 'Production Manager',
        permissions: permissionsData.filter(p =>
          ['orderReceived', 'salesOrderBooking', 'artWork', 'jobSheetPreparation',
           'foils', 'emboss', 'dieDrawing', 'printingPlate', 'coatingPlate',
           'jobCardGenerate', 'dashboard'].includes(p.moduleName)
        ).map(p => p.permissionName),
        status: 1
      },
      {
        roleId: 3,
        roleName: 'Sales Executive',
        permissions: permissionsData.filter(p =>
          ['client', 'product', 'category', 'orderReceived', 'dashboard'].includes(p.moduleName)
        ).map(p => p.permissionName),
        status: 1
      },
      {
        roleId: 4,
        roleName: 'Viewer',
        permissions: permissionsData.filter(p => p.actionType === 'read').map(p => p.permissionName),
        status: 1
      }
    ];
    const roleResult = await db.collection('roles').insertMany(
      rolesData.map(r => ({ ...r, createdAt: new Date(), updatedAt: new Date() }))
    );
    const roleIds = Object.values(roleResult.insertedIds);
    console.log(`   ✓ Created ${rolesData.length} roles`);

    // ============================================
    // 5. USERS (5)
    // ============================================
    console.log('👥 Creating Users...');
    const hashedPassword = await bcrypt.hash('Test@123', 10);
    const usersData = [
      { name: 'Test Admin', email: 'admin@test.com', userName: 'testadmin', roleIndex: 0 },
      { name: 'Rajesh Kumar', email: 'rajesh@test.com', userName: 'rajesh', roleIndex: 1 },
      { name: 'Priya Sharma', email: 'priya@test.com', userName: 'priya', roleIndex: 2 },
      { name: 'Amit Patel', email: 'amit@test.com', userName: 'amit', roleIndex: 1 },
      { name: 'Viewer User', email: 'viewer@test.com', userName: 'viewer', roleIndex: 3 }
    ];
    const userResult = await db.collection('users').insertMany(
      usersData.map((u, i) => ({
        name: u.name,
        email: u.email,
        userName: u.userName,
        password: hashedPassword,
        number: `98765432${10 + i}`,
        roles: [roleIds[u.roleIndex]], // Store ObjectId reference, not full object
        department: deptIds[i % deptIds.length],
        designation: desigIds[i % desigIds.length],
        status: 1,
        tokenVersion: 0,
        createdAt: new Date(),
        updatedAt: new Date()
      }))
    );
    const userIds = Object.values(userResult.insertedIds);
    const adminUserId = userIds[0];
    console.log(`   ✓ Created ${usersData.length} users`);

    // ============================================
    // 6. CATEGORIES (5)
    // ============================================
    console.log('📁 Creating Categories...');
    const categoriesData = [
      { name: 'Box' },
      { name: 'Label' },
      { name: 'Insert' },
      { name: 'Brochure' },
      { name: 'Catch Cover' }
    ];
    const catResult = await db.collection('categories').insertMany(
      categoriesData.map(c => ({
        ...c, status: 1, createdBy: adminUserId, updatedBy: adminUserId,
        createdAt: new Date(), updatedAt: new Date()
      }))
    );
    const categoryIds = Object.values(catResult.insertedIds);
    console.log(`   ✓ Created ${categoriesData.length} categories`);

    // ============================================
    // 7. PAPER TYPES (6)
    // ============================================
    console.log('📄 Creating Paper Types...');
    const paperTypesData = [
      { name: 'Art Paper' },
      { name: 'Maplitho' },
      { name: 'Chromo Paper' },
      { name: 'Duplex Board' },
      { name: 'Kraft Paper' },
      { name: 'Bond Paper' }
    ];
    const ptResult = await db.collection('papertypes').insertMany(
      paperTypesData.map(p => ({
        ...p, status: 1, createdBy: adminUserId, updatedBy: adminUserId,
        createdAt: new Date(), updatedAt: new Date()
      }))
    );
    const paperTypeIds = Object.values(ptResult.insertedIds);
    console.log(`   ✓ Created ${paperTypesData.length} paper types`);

    // ============================================
    // 8. PAPERS (10)
    // ============================================
    console.log('📃 Creating Papers...');
    const papersData = [
      { name: 'Art Paper 80 GSM', gsm: 80, paperType: paperTypeIds[0] },
      { name: 'Art Paper 100 GSM', gsm: 100, paperType: paperTypeIds[0] },
      { name: 'Art Paper 130 GSM', gsm: 130, paperType: paperTypeIds[0] },
      { name: 'Maplitho 70 GSM', gsm: 70, paperType: paperTypeIds[1] },
      { name: 'Maplitho 90 GSM', gsm: 90, paperType: paperTypeIds[1] },
      { name: 'Chromo 90 GSM', gsm: 90, paperType: paperTypeIds[2] },
      { name: 'Duplex 250 GSM', gsm: 250, paperType: paperTypeIds[3] },
      { name: 'Duplex 300 GSM', gsm: 300, paperType: paperTypeIds[3] },
      { name: 'Kraft 120 GSM', gsm: 120, paperType: paperTypeIds[4] },
      { name: 'Bond 70 GSM', gsm: 70, paperType: paperTypeIds[5] }
    ];
    const paperResult = await db.collection('papers').insertMany(
      papersData.map(p => ({
        ...p, status: 1, createdBy: adminUserId, updatedBy: adminUserId,
        createdAt: new Date(), updatedAt: new Date()
      }))
    );
    const paperIds = Object.values(paperResult.insertedIds);
    console.log(`   ✓ Created ${papersData.length} papers`);

    // ============================================
    // 9. MACHINES (8)
    // ============================================
    console.log('🖨️  Creating Machines...');
    const machinesData = [
      { name: 'Heidelberg SM 74', type: 'Offset', capacity: '15000 sheets/hr' },
      { name: 'Heidelberg SM 52', type: 'Offset', capacity: '10000 sheets/hr' },
      { name: 'Komori Lithrone', type: 'Offset', capacity: '16000 sheets/hr' },
      { name: 'UV Coating Machine', type: 'Coating', capacity: '5000 sheets/hr' },
      { name: 'Lamination Machine', type: 'Lamination', capacity: '3000 sheets/hr' },
      { name: 'Die Cutting Machine', type: 'Die Cut', capacity: '8000 sheets/hr' },
      { name: 'Foil Stamping Machine', type: 'Foil', capacity: '2000 sheets/hr' },
      { name: 'Embossing Machine', type: 'Emboss', capacity: '2500 sheets/hr' }
    ];
    const machineResult = await db.collection('machines').insertMany(
      machinesData.map(m => ({
        ...m, status: 1, createdBy: adminUserId, updatedBy: adminUserId,
        createdAt: new Date(), updatedAt: new Date()
      }))
    );
    const machineIds = Object.values(machineResult.insertedIds);
    console.log(`   ✓ Created ${machinesData.length} machines`);

    // ============================================
    // 10. ORDER MODES (4)
    // ============================================
    console.log('📞 Creating Order Modes...');
    const orderModesData = [
      { name: 'Email' },
      { name: 'Phone' },
      { name: 'WhatsApp' },
      { name: 'In Person' }
    ];
    const omResult = await db.collection('ordermodes').insertMany(
      orderModesData.map(o => ({
        ...o, status: 1, createdBy: adminUserId, updatedBy: adminUserId,
        createdAt: new Date(), updatedAt: new Date()
      }))
    );
    const orderModeIds = Object.values(omResult.insertedIds);
    console.log(`   ✓ Created ${orderModesData.length} order modes`);

    // ============================================
    // 11. GST RATES (4)
    // ============================================
    console.log('💰 Creating GST Rates...');
    const gstData = [
      { name: '0%', value: 0 },
      { name: '5%', value: 5 },
      { name: '12%', value: 12 },
      { name: '18%', value: 18 }
    ];
    await db.collection('gsts').insertMany(
      gstData.map(g => ({
        ...g, status: 1, createdBy: adminUserId,
        createdAt: new Date(), updatedAt: new Date()
      }))
    );
    console.log(`   ✓ Created ${gstData.length} GST rates`);

    // ============================================
    // 12. COATINGS (5)
    // ============================================
    console.log('✨ Creating Coatings...');
    const coatingsData = [
      { name: 'UV Coating' },
      { name: 'Water Based Coating' },
      { name: 'Spot UV' },
      { name: 'Drip Off' },
      { name: 'Matt Lamination' }
    ];
    const coatingResult = await db.collection('coatings').insertMany(
      coatingsData.map(c => ({
        ...c, status: 1, createdBy: adminUserId, updatedBy: adminUserId,
        createdAt: new Date(), updatedAt: new Date()
      }))
    );
    const coatingIds = Object.values(coatingResult.insertedIds);
    console.log(`   ✓ Created ${coatingsData.length} coatings`);

    // ============================================
    // 13. LAMINATIONS (4)
    // ============================================
    console.log('🎞️  Creating Laminations...');
    const laminationsData = [
      { name: 'Gloss Lamination' },
      { name: 'Matt Lamination' },
      { name: 'Soft Touch Lamination' },
      { name: 'Thermal Lamination' }
    ];
    const lamResult = await db.collection('laminations').insertMany(
      laminationsData.map(l => ({
        ...l, status: 1, createdBy: adminUserId, updatedBy: adminUserId,
        createdAt: new Date(), updatedAt: new Date()
      }))
    );
    const laminationIds = Object.values(lamResult.insertedIds);
    console.log(`   ✓ Created ${laminationsData.length} laminations`);

    // ============================================
    // 14. BINDINGS (4)
    // ============================================
    console.log('📚 Creating Bindings...');
    const bindingsData = [
      { name: 'Perfect Binding' },
      { name: 'Saddle Stitch' },
      { name: 'Wire-O Binding' },
      { name: 'Case Binding' }
    ];
    await db.collection('bindings').insertMany(
      bindingsData.map(b => ({
        ...b, status: 1, createdBy: adminUserId, updatedBy: adminUserId,
        createdAt: new Date(), updatedAt: new Date()
      }))
    );
    console.log(`   ✓ Created ${bindingsData.length} bindings`);

    // ============================================
    // 15. PESTINGS (3)
    // ============================================
    console.log('🧪 Creating Pestings...');
    const pestingsData = [
      { name: 'Manual Pesting' },
      { name: 'Auto Pesting' },
      { name: 'Window Pesting' }
    ];
    await db.collection('pestings').insertMany(
      pestingsData.map(p => ({
        ...p, status: 1, createdBy: adminUserId, updatedBy: adminUserId,
        createdAt: new Date(), updatedAt: new Date()
      }))
    );
    console.log(`   ✓ Created ${pestingsData.length} pestings`);

    // ============================================
    // 16. INK AND CHEMICALS (6)
    // ============================================
    console.log('🎨 Creating Ink and Chemicals...');
    const inkData = [
      { name: 'Process Black Ink' },
      { name: 'Process Cyan Ink' },
      { name: 'Process Magenta Ink' },
      { name: 'Process Yellow Ink' },
      { name: 'Pantone Gold Ink' },
      { name: 'Fountain Solution' }
    ];
    await db.collection('inkandchemicals').insertMany(
      inkData.map(i => ({
        ...i, status: 1, createdBy: adminUserId, updatedBy: adminUserId,
        createdAt: new Date(), updatedAt: new Date()
      }))
    );
    console.log(`   ✓ Created ${inkData.length} ink and chemicals`);

    // ============================================
    // 17. OFFSET DIES (5)
    // ============================================
    console.log('⚙️  Creating Offset Dies...');
    const offsetDiesData = [
      { name: 'Box Die 10x10x5' },
      { name: 'Box Die 15x10x5' },
      { name: 'Label Die Round' },
      { name: 'Label Die Square' },
      { name: 'Custom Die A' }
    ];
    await db.collection('offsetdies').insertMany(
      offsetDiesData.map(o => ({
        ...o, status: 1, createdBy: adminUserId, updatedBy: adminUserId,
        createdAt: new Date(), updatedAt: new Date()
      }))
    );
    console.log(`   ✓ Created ${offsetDiesData.length} offset dies`);

    // ============================================
    // 18. CLIENTS (10)
    // ============================================
    console.log('🏭 Creating Clients...');
    const clientsData = [
      { clientName: 'ABC Pharmaceuticals', mailingName: 'ABC Pharma', email: 'abc@pharma.com', city: 'Mumbai' },
      { clientName: 'XYZ Healthcare', mailingName: 'XYZ Health', email: 'xyz@health.com', city: 'Delhi' },
      { clientName: 'Sunrise Medicines', mailingName: 'Sunrise Med', email: 'sunrise@med.com', city: 'Ahmedabad' },
      { clientName: 'Global Cosmetics', mailingName: 'Global Cosmo', email: 'global@cosmo.com', city: 'Pune' },
      { clientName: 'Nature Foods', mailingName: 'Nature Foods', email: 'nature@foods.com', city: 'Surat' },
      { clientName: 'Tech Solutions', mailingName: 'Tech Sol', email: 'tech@sol.com', city: 'Bangalore' },
      { clientName: 'Fashion Hub', mailingName: 'Fashion Hub', email: 'fashion@hub.com', city: 'Chennai' },
      { clientName: 'Organic Life', mailingName: 'Organic Life', email: 'organic@life.com', city: 'Hyderabad' },
      { clientName: 'Power Electronics', mailingName: 'Power Elec', email: 'power@elec.com', city: 'Kolkata' },
      { clientName: 'Green Energy', mailingName: 'Green Energy', email: 'green@energy.com', city: 'Jaipur' }
    ];
    const clientResult = await db.collection('clients').insertMany(
      clientsData.map((c, i) => ({
        clientName: c.clientName,
        mailingName: c.mailingName,
        companyNumber: `98765${43210 + i}`,
        officeAddress: `${100 + i} Industrial Area, ${c.city}`,
        officeDist: c.city,
        officePincode: 400001 + (i * 10000),
        email: c.email,
        pan: `ABCDE${1234 + i}F`,
        gstNo: `27ABCDE${1234 + i}F1Z${i}`,
        isFactory: i % 2 === 0 ? '1' : '0',
        isSameAddress: i % 2 === 0,
        status: 1,
        createdBy: adminUserId,
        updatedBy: adminUserId,
        createdAt: new Date(),
        updatedAt: new Date()
      }))
    );
    const clientIds = Object.values(clientResult.insertedIds);
    console.log(`   ✓ Created ${clientsData.length} clients`);

    // ============================================
    // 19. VENDORS (5)
    // ============================================
    console.log('🏬 Creating Vendors...');
    const vendorsData = [
      { vendorName: 'Print Solutions', mailingName: 'Print Sol', city: 'Ahmedabad' },
      { vendorName: 'Paper House', mailingName: 'Paper House', city: 'Mumbai' },
      { vendorName: 'Ink Masters', mailingName: 'Ink Masters', city: 'Delhi' },
      { vendorName: 'Die Works', mailingName: 'Die Works', city: 'Surat' },
      { vendorName: 'Foil Experts', mailingName: 'Foil Experts', city: 'Rajkot' }
    ];
    const vendorResult = await db.collection('vendors').insertMany(
      vendorsData.map((v, i) => ({
        vendorName: v.vendorName,
        mailingName: v.mailingName,
        companyNumber: `87654${32100 + i}`,
        officeAddress: `${200 + i} Vendor Street, ${v.city}`,
        officeDist: v.city,
        officePincode: 380001 + (i * 1000),
        email: `${v.mailingName.toLowerCase().replace(' ', '')}@vendor.com`,
        pan: `VNDPR${9876 + i}H`,
        gstNo: `24VNDPR${9876 + i}H1Z${i}`,
        status: 1,
        createdBy: adminUserId,
        updatedBy: adminUserId,
        createdAt: new Date(),
        updatedAt: new Date()
      }))
    );
    const vendorIds = Object.values(vendorResult.insertedIds);
    console.log(`   ✓ Created ${vendorsData.length} vendors`);

    // ============================================
    // 20. SUPPLIERS (5)
    // ============================================
    console.log('📦 Creating Suppliers...');
    const suppliersData = [
      { supplierName: 'Paper World', mailingName: 'Paper World Pvt Ltd', city: 'Surat' },
      { supplierName: 'Ink Supply Co', mailingName: 'Ink Supply', city: 'Mumbai' },
      { supplierName: 'Chemical House', mailingName: 'Chemical House', city: 'Vadodara' },
      { supplierName: 'Plate Makers', mailingName: 'Plate Makers', city: 'Ahmedabad' },
      { supplierName: 'Foil Traders', mailingName: 'Foil Traders', city: 'Rajkot' }
    ];
    const supplierResult = await db.collection('suppliers').insertMany(
      suppliersData.map((s, i) => ({
        supplierName: s.supplierName,
        mailingName: s.mailingName,
        companyNumber: `76543${21000 + i}`,
        officeAddress: `${300 + i} Supply Lane, ${s.city}`,
        officeDist: s.city,
        officePincode: 395001 + (i * 1000),
        email: `${s.supplierName.toLowerCase().replace(' ', '')}@supplier.com`,
        pan: `SPLPR${1234 + i}J`,
        gstNo: `24SPLPR${1234 + i}J1Z${i}`,
        status: 1,
        createdBy: adminUserId,
        updatedBy: adminUserId,
        createdAt: new Date(),
        updatedAt: new Date()
      }))
    );
    const supplierIds = Object.values(supplierResult.insertedIds);
    console.log(`   ✓ Created ${suppliersData.length} suppliers`);

    // ============================================
    // 21. PRODUCTS (15)
    // ============================================
    console.log('📦 Creating Products...');
    const productsData = [
      { productName: 'Tablet Box 10x10', category: categoryIds[0], size: '10x10x5', client: clientIds[0] },
      { productName: 'Tablet Box 15x10', category: categoryIds[0], size: '15x10x5', client: clientIds[0] },
      { productName: 'Syrup Box Large', category: categoryIds[0], size: '20x15x10', client: clientIds[1] },
      { productName: 'Syrup Label', category: categoryIds[1], size: '5x3', client: clientIds[1] },
      { productName: 'Capsule Label', category: categoryIds[1], size: '4x2', client: clientIds[2] },
      { productName: 'Medicine Insert A4', category: categoryIds[2], size: 'A4', client: clientIds[0] },
      { productName: 'Medicine Insert A5', category: categoryIds[2], size: 'A5', client: clientIds[1] },
      { productName: 'Product Brochure', category: categoryIds[3], size: 'A4 Trifold', client: clientIds[3] },
      { productName: 'Company Brochure', category: categoryIds[3], size: 'A3 Bifold', client: clientIds[4] },
      { productName: 'Catch Cover Small', category: categoryIds[4], size: '10x8', client: clientIds[2] },
      { productName: 'Catch Cover Large', category: categoryIds[4], size: '15x12', client: clientIds[3] },
      { productName: 'Cosmetic Box', category: categoryIds[0], size: '12x8x4', client: clientIds[3] },
      { productName: 'Food Label', category: categoryIds[1], size: '6x4', client: clientIds[4] },
      { productName: 'Tech Manual', category: categoryIds[2], size: 'A4', client: clientIds[5] },
      { productName: 'Fashion Catalog', category: categoryIds[3], size: 'A4', client: clientIds[6] }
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
    console.log(`   ✓ Created ${productsData.length} products`);

    // ============================================
    // 22. FOILS BLOCKS (5)
    // ============================================
    console.log('🔲 Creating Foils Blocks...');
    const foilsBlocksData = [
      { name: 'Gold Foil Block A', size: '10x10' },
      { name: 'Silver Foil Block A', size: '10x10' },
      { name: 'Holographic Block', size: '15x15' },
      { name: 'Copper Foil Block', size: '8x8' },
      { name: 'Custom Foil Block', size: '12x12' }
    ];
    const fbResult = await db.collection('foilsblocks').insertMany(
      foilsBlocksData.map(f => ({
        ...f, status: 1, createdBy: adminUserId, updatedBy: adminUserId,
        createdAt: new Date(), updatedAt: new Date()
      }))
    );
    const foilsBlockIds = Object.values(fbResult.insertedIds);
    console.log(`   ✓ Created ${foilsBlocksData.length} foils blocks`);

    // ============================================
    // 23. EMBOSS BLOCKS (5)
    // ============================================
    console.log('🔳 Creating Emboss Blocks...');
    const embossBlocksData = [
      { name: 'Logo Emboss Block', size: '5x5' },
      { name: 'Text Emboss Block', size: '10x3' },
      { name: 'Border Emboss Block', size: '15x15' },
      { name: 'Pattern Emboss Block', size: '8x8' },
      { name: 'Custom Emboss Block', size: '12x12' }
    ];
    const ebResult = await db.collection('embossblocks').insertMany(
      embossBlocksData.map(e => ({
        ...e, status: 1, createdBy: adminUserId, updatedBy: adminUserId,
        createdAt: new Date(), updatedAt: new Date()
      }))
    );
    const embossBlockIds = Object.values(ebResult.insertedIds);
    console.log(`   ✓ Created ${embossBlocksData.length} emboss blocks`);

    // ============================================
    // 24. COUNTERS (for auto-increment)
    // ============================================
    console.log('🔢 Creating Counters...');
    await db.collection('counters').insertMany([
      { _id: 'orderReceivedNo', seq: 100 },
      { _id: 'salesOrderBookingNo', seq: 100 },
      { _id: 'artWorkNo', seq: 100 },
      { _id: 'jobSheetNo', seq: 100 }
    ]);
    console.log(`   ✓ Created 4 counters`);

    // ============================================
    // 25. ORDER RECEIVED (15 orders)
    // ============================================
    console.log('📋 Creating Orders Received...');
    const ordersData = [];
    for (let i = 0; i < 15; i++) {
      const clientIndex = i % clientIds.length;
      const productIndex = i % productIds.length;
      const orderModeIndex = i % orderModeIds.length;
      const categoryIndex = i % categoryIds.length;

      ordersData.push({
        orderReceivedNo: 101 + i,
        client: clientIds[clientIndex],
        category: categoryIds[categoryIndex],
        product: productIds[productIndex],
        orderMode: orderModeIds[orderModeIndex],
        orderQty: (i + 1) * 1000,
        rate: 50 + (i * 5),
        remarks: `Test order ${i + 1}`,
        orderStatus: i < 10 ? 'pending' : 'complete',
        status: 1,
        createdBy: adminUserId,
        updatedBy: adminUserId,
        createdAt: new Date(Date.now() - (i * 24 * 60 * 60 * 1000)), // Different dates
        updatedAt: new Date()
      });
    }
    const orderResult = await db.collection('orderreceiveds').insertMany(ordersData);
    const orderIds = Object.values(orderResult.insertedIds);
    console.log(`   ✓ Created ${ordersData.length} orders received`);

    // ============================================
    // 26. SALES ORDER BOOKING (10)
    // ============================================
    console.log('📝 Creating Sales Order Bookings...');
    const sobData = [];
    for (let i = 0; i < 10; i++) {
      sobData.push({
        salesOrderBookingNo: 101 + i,
        orderReceived: orderIds[i],
        client: clientIds[i % clientIds.length],
        category: categoryIds[i % categoryIds.length],
        product: productIds[i % productIds.length],
        orderQty: (i + 1) * 1000,
        rate: 50 + (i * 5),
        paper: paperIds[i % paperIds.length],
        machine: machineIds[i % machineIds.length],
        coating: coatingIds[i % coatingIds.length],
        lamination: laminationIds[i % laminationIds.length],
        remarks: `SOB for order ${i + 1}`,
        sobStatus: i < 7 ? 'pending' : 'complete',
        status: 1,
        createdBy: adminUserId,
        updatedBy: adminUserId,
        createdAt: new Date(Date.now() - (i * 24 * 60 * 60 * 1000)),
        updatedAt: new Date()
      });
    }
    const sobResult = await db.collection('salesorderbookings').insertMany(sobData);
    const sobIds = Object.values(sobResult.insertedIds);
    console.log(`   ✓ Created ${sobData.length} sales order bookings`);

    // ============================================
    // 27. ART WORK (8)
    // ============================================
    console.log('🎨 Creating Art Works...');
    const artWorkData = [];
    for (let i = 0; i < 8; i++) {
      artWorkData.push({
        artWorkNo: 101 + i,
        salesOrderBooking: sobIds[i],
        client: clientIds[i % clientIds.length],
        category: categoryIds[i % categoryIds.length],
        product: productIds[i % productIds.length],
        orderQty: (i + 1) * 1000,
        artWorkStatus: i < 5 ? 'pending' : 'approved',
        isFoilsSent: i % 2 === 0,
        isEmbossSent: i % 3 === 0,
        isDieDrawingSent: i % 2 === 0,
        isPrintingPlateSent: i < 4,
        isCoatingPlateSent: i < 3,
        remarks: `Artwork for SOB ${i + 1}`,
        status: 1,
        createdBy: adminUserId,
        updatedBy: adminUserId,
        createdAt: new Date(Date.now() - (i * 24 * 60 * 60 * 1000)),
        updatedAt: new Date()
      });
    }
    const artWorkResult = await db.collection('artworks').insertMany(artWorkData);
    const artWorkIds = Object.values(artWorkResult.insertedIds);
    console.log(`   ✓ Created ${artWorkData.length} art works`);

    // ============================================
    // 28. FOILS (5)
    // ============================================
    console.log('✨ Creating Foils...');
    const foilsData = [];
    for (let i = 0; i < 5; i++) {
      foilsData.push({
        artWork: artWorkIds[i],
        foilsBlock: foilsBlockIds[i % foilsBlockIds.length],
        client: clientIds[i % clientIds.length],
        product: productIds[i % productIds.length],
        vendor: vendorIds[i % vendorIds.length],
        foilsColor: ['Gold', 'Silver', 'Copper', 'Holographic', 'Matte Gold'][i],
        foilsSize: `${10 + i}x${10 + i}`,
        foilsStatus: i < 3 ? 'pending' : 'complete',
        status: 1,
        createdBy: adminUserId,
        updatedBy: adminUserId,
        createdAt: new Date(),
        updatedAt: new Date()
      });
    }
    await db.collection('foils').insertMany(foilsData);
    console.log(`   ✓ Created ${foilsData.length} foils`);

    // ============================================
    // 29. EMBOSS (5)
    // ============================================
    console.log('🔲 Creating Emboss...');
    const embossData = [];
    for (let i = 0; i < 5; i++) {
      embossData.push({
        artWork: artWorkIds[i],
        embossBlock: embossBlockIds[i % embossBlockIds.length],
        client: clientIds[i % clientIds.length],
        product: productIds[i % productIds.length],
        vendor: vendorIds[i % vendorIds.length],
        embossType: ['Blind Emboss', 'Foil Emboss', 'Deboss', 'Multi-Level', 'Registered'][i],
        embossSize: `${8 + i}x${8 + i}`,
        embossStatus: i < 3 ? 'pending' : 'complete',
        status: 1,
        createdBy: adminUserId,
        updatedBy: adminUserId,
        createdAt: new Date(),
        updatedAt: new Date()
      });
    }
    await db.collection('embosses').insertMany(embossData);
    console.log(`   ✓ Created ${embossData.length} emboss entries`);

    // ============================================
    // 30. DIE DRAWING (5)
    // ============================================
    console.log('📐 Creating Die Drawings...');
    const dieDrawingData = [];
    for (let i = 0; i < 5; i++) {
      dieDrawingData.push({
        artWork: artWorkIds[i],
        client: clientIds[i % clientIds.length],
        product: productIds[i % productIds.length],
        vendor: vendorIds[i % vendorIds.length],
        dieSize: `${15 + i}x${12 + i}`,
        dieType: ['Rotary', 'Flat Bed', 'Semi-Rotary', 'Magnetic', 'Flexible'][i],
        dieDrawingStatus: i < 3 ? 'pending' : 'approved',
        status: 1,
        createdBy: adminUserId,
        updatedBy: adminUserId,
        createdAt: new Date(),
        updatedAt: new Date()
      });
    }
    await db.collection('diedrawings').insertMany(dieDrawingData);
    console.log(`   ✓ Created ${dieDrawingData.length} die drawings`);

    // ============================================
    // 31. PRINTING PLATES (6)
    // ============================================
    console.log('🖼️  Creating Printing Plates...');
    const printingPlateData = [];
    for (let i = 0; i < 6; i++) {
      printingPlateData.push({
        artWork: artWorkIds[i % artWorkIds.length],
        client: clientIds[i % clientIds.length],
        product: productIds[i % productIds.length],
        vendor: vendorIds[i % vendorIds.length],
        plateSize: `${20 + i}x${25 + i}`,
        plateType: ['CTP', 'CTF', 'Polymer', 'Aluminum', 'Photopolymer', 'Flexo'][i],
        colors: ['CMYK', 'CMYK + Gold', 'CMYK + Silver', 'Pantone', '2 Color', '6 Color'][i],
        printingPlateStatus: i < 4 ? 'pending' : 'complete',
        status: 1,
        createdBy: adminUserId,
        updatedBy: adminUserId,
        createdAt: new Date(),
        updatedAt: new Date()
      });
    }
    await db.collection('printingplates').insertMany(printingPlateData);
    console.log(`   ✓ Created ${printingPlateData.length} printing plates`);

    // ============================================
    // 32. COATING PLATES (4)
    // ============================================
    console.log('🎯 Creating Coating Plates...');
    const coatingPlateData = [];
    for (let i = 0; i < 4; i++) {
      coatingPlateData.push({
        artWork: artWorkIds[i],
        client: clientIds[i % clientIds.length],
        product: productIds[i % productIds.length],
        vendor: vendorIds[i % vendorIds.length],
        plateSize: `${18 + i}x${22 + i}`,
        coatingType: coatingIds[i % coatingIds.length],
        coatingPlateStatus: i < 2 ? 'pending' : 'complete',
        status: 1,
        createdBy: adminUserId,
        updatedBy: adminUserId,
        createdAt: new Date(),
        updatedAt: new Date()
      });
    }
    await db.collection('coatingplates').insertMany(coatingPlateData);
    console.log(`   ✓ Created ${coatingPlateData.length} coating plates`);

    // ============================================
    // 33. JOB SHEET PREPARATION (6)
    // ============================================
    console.log('📄 Creating Job Sheet Preparations...');
    const jobSheetData = [];
    for (let i = 0; i < 6; i++) {
      jobSheetData.push({
        jobSheetNo: 101 + i,
        artWork: artWorkIds[i % artWorkIds.length],
        salesOrderBooking: sobIds[i % sobIds.length],
        client: clientIds[i % clientIds.length],
        product: productIds[i % productIds.length],
        machine: machineIds[i % machineIds.length],
        paper: paperIds[i % paperIds.length],
        orderQty: (i + 1) * 1000,
        printQty: (i + 1) * 1100,
        paperSize: `${20 + i}x${25 + i}`,
        ups: (i + 1) * 2,
        jobSheetStatus: i < 4 ? 'pending' : 'approved',
        isJobCardCreated: i >= 4,
        status: 1,
        createdBy: adminUserId,
        updatedBy: adminUserId,
        createdAt: new Date(),
        updatedAt: new Date()
      });
    }
    const jsResult = await db.collection('jobsheetpreparations').insertMany(jobSheetData);
    const jobSheetIds = Object.values(jsResult.insertedIds);
    console.log(`   ✓ Created ${jobSheetData.length} job sheet preparations`);

    // ============================================
    // 34. JOB CARD GENERATE (4)
    // ============================================
    console.log('🎫 Creating Job Cards...');
    const jobCardData = [];
    for (let i = 0; i < 4; i++) {
      jobCardData.push({
        jobCardNo: 101 + i,
        jobSheetPreparation: jobSheetIds[i + 2], // Last 4 job sheets
        artWork: artWorkIds[i % artWorkIds.length],
        client: clientIds[i % clientIds.length],
        product: productIds[i % productIds.length],
        machine: machineIds[i % machineIds.length],
        orderQty: (i + 1) * 1000,
        printQty: (i + 1) * 1100,
        jobCardStatus: i < 2 ? 'in_progress' : 'complete',
        status: 1,
        createdBy: adminUserId,
        updatedBy: adminUserId,
        createdAt: new Date(),
        updatedAt: new Date()
      });
    }
    await db.collection('jobcardgenerates').insertMany(jobCardData);
    console.log(`   ✓ Created ${jobCardData.length} job cards`);

    // ============================================
    // SUMMARY
    // ============================================
    console.log('\n========================================');
    console.log('✅ COMPREHENSIVE TEST DATA SEEDED!');
    console.log('========================================\n');

    console.log('📋 LOGIN CREDENTIALS:');
    console.log('┌─────────────────┬──────────────┬────────────────────┐');
    console.log('│ Username        │ Password     │ Role               │');
    console.log('├─────────────────┼──────────────┼────────────────────┤');
    console.log('│ testadmin       │ Test@123     │ Super Admin        │');
    console.log('│ rajesh          │ Test@123     │ Production Manager │');
    console.log('│ priya           │ Test@123     │ Sales Executive    │');
    console.log('│ amit            │ Test@123     │ Production Manager │');
    console.log('│ viewer          │ Test@123     │ Viewer (Read Only) │');
    console.log('└─────────────────┴──────────────┴────────────────────┘\n');

    console.log('📦 DATA CREATED:');
    console.log('┌────────────────────────────┬───────┐');
    console.log('│ Entity                     │ Count │');
    console.log('├────────────────────────────┼───────┤');
    console.log(`│ Permissions                │  ${permissionsData.length}  │`);
    console.log(`│ Roles                      │   ${rolesData.length}   │`);
    console.log(`│ Users                      │   ${usersData.length}   │`);
    console.log(`│ Departments                │   ${departmentsData.length}   │`);
    console.log(`│ Designations               │   ${designationsData.length}   │`);
    console.log(`│ Categories                 │   ${categoriesData.length}   │`);
    console.log(`│ Paper Types                │   ${paperTypesData.length}   │`);
    console.log(`│ Papers                     │  ${papersData.length}   │`);
    console.log(`│ Machines                   │   ${machinesData.length}   │`);
    console.log(`│ Order Modes                │   ${orderModesData.length}   │`);
    console.log(`│ GST Rates                  │   ${gstData.length}   │`);
    console.log(`│ Coatings                   │   ${coatingsData.length}   │`);
    console.log(`│ Laminations                │   ${laminationsData.length}   │`);
    console.log(`│ Bindings                   │   ${bindingsData.length}   │`);
    console.log(`│ Pestings                   │   ${pestingsData.length}   │`);
    console.log(`│ Ink & Chemicals            │   ${inkData.length}   │`);
    console.log(`│ Offset Dies                │   ${offsetDiesData.length}   │`);
    console.log(`│ Clients                    │  ${clientsData.length}   │`);
    console.log(`│ Vendors                    │   ${vendorsData.length}   │`);
    console.log(`│ Suppliers                  │   ${suppliersData.length}   │`);
    console.log(`│ Products                   │  ${productsData.length}   │`);
    console.log(`│ Foils Blocks               │   ${foilsBlocksData.length}   │`);
    console.log(`│ Emboss Blocks              │   ${embossBlocksData.length}   │`);
    console.log(`│ Orders Received            │  ${ordersData.length}   │`);
    console.log(`│ Sales Order Bookings       │  ${sobData.length}   │`);
    console.log(`│ Art Works                  │   ${artWorkData.length}   │`);
    console.log(`│ Foils                      │   ${foilsData.length}   │`);
    console.log(`│ Emboss                     │   ${embossData.length}   │`);
    console.log(`│ Die Drawings               │   ${dieDrawingData.length}   │`);
    console.log(`│ Printing Plates            │   ${printingPlateData.length}   │`);
    console.log(`│ Coating Plates             │   ${coatingPlateData.length}   │`);
    console.log(`│ Job Sheet Preparations     │   ${jobSheetData.length}   │`);
    console.log(`│ Job Cards                  │   ${jobCardData.length}   │`);
    console.log('└────────────────────────────┴───────┘\n');

    console.log('🔗 RELATIONSHIPS CREATED:');
    console.log('   • Orders → linked to Clients, Products, Categories');
    console.log('   • Sales Order Bookings → linked to Orders, Paper, Machine');
    console.log('   • Art Works → linked to SOBs, with flags for production');
    console.log('   • Production entities → linked to Art Works, Vendors');
    console.log('   • Job Sheets → linked to Art Works, Machines');
    console.log('   • Job Cards → linked to Job Sheets\n');

    await mongoose.connection.close();
    process.exit(0);
  } catch (error) {
    console.error('❌ Error:', error);
    process.exit(1);
  }
}

seedComprehensiveData();
