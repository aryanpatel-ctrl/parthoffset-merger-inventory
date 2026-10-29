/**
 * Update Role Permissions Script
 * Assigns all permissions to Super Admin role
 *
 * Usage: MONGO_URI="your_uri" node update_role_permissions.js
 */

const mongoose = require('mongoose');
require('dotenv').config();

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/parthoffsets';

async function updateRolePermissions() {
  try {
    await mongoose.connect(MONGO_URI);
    console.log('Connected to database\n');

    const db = mongoose.connection.db;

    // Get all permissions
    const permissions = await db.collection('permissions').find({
      status: { $ne: 2 }
    }).toArray();

    console.log(`Found ${permissions.length} permissions`);

    // Get all permission values
    const allPermissionValues = permissions.map(p => p.permissionValue || p.value).filter(Boolean);
    console.log(`Permission values to assign: ${allPermissionValues.length}\n`);

    // Get all roles
    const roles = await db.collection('roles').find({
      status: { $ne: 2 }
    }).toArray();

    console.log(`Found ${roles.length} roles:`);
    roles.forEach(r => console.log(`  - ${r.roleName} (ID: ${r._id})`));
    console.log('');

    // Update each role with all permissions
    for (const role of roles) {
      const roleName = role.roleName || 'Unknown';

      // Check if it's admin/super admin - give all permissions
      const isAdmin = roleName.toLowerCase().includes('admin') ||
                      roleName.toLowerCase().includes('super');

      if (isAdmin) {
        // Give all permissions to admin roles
        await db.collection('roles').updateOne(
          { _id: role._id },
          {
            $set: {
              permissions: allPermissionValues,
              updatedAt: new Date()
            }
          }
        );
        console.log(`✓ Updated "${roleName}" with ALL ${allPermissionValues.length} permissions`);
      } else {
        // For non-admin roles, just add read permissions if they have none
        const currentPermissions = role.permissions || [];
        if (currentPermissions.length === 0) {
          // Add basic read permissions
          const readPermissions = allPermissionValues.filter(p => p.endsWith('_read'));
          await db.collection('roles').updateOne(
            { _id: role._id },
            {
              $set: {
                permissions: readPermissions,
                updatedAt: new Date()
              }
            }
          );
          console.log(`✓ Updated "${roleName}" with ${readPermissions.length} read permissions`);
        } else {
          console.log(`- "${roleName}" already has ${currentPermissions.length} permissions (skipped)`);
        }
      }
    }

    console.log('\n✓ Role permissions updated successfully!');

    // Verify
    console.log('\n--- Verification ---');
    const updatedRoles = await db.collection('roles').find({ status: { $ne: 2 } }).toArray();
    for (const role of updatedRoles) {
      const permCount = (role.permissions || []).length;
      console.log(`${role.roleName}: ${permCount} permissions`);
    }

  } catch (error) {
    console.error('Error updating role permissions:', error);
  } finally {
    await mongoose.disconnect();
    console.log('\nDisconnected from database');
  }
}

updateRolePermissions();
