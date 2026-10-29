/**
 * Auth Module
 * Contains authentication and user management pages
 * Matches backend: modules/auth (auth, user, role, permission controllers)
 */

// Authentication
export { default as Signin } from './pages/Signin';
export { default as ForgotPassword } from './pages/ForgotPassword';
export { default as ResetPassword } from './pages/ResetPassword';

// User Management
export { default as User } from './pages/User/User';
export { default as UserUpdateForm } from './pages/User/UserUpdateForm';

// Role Management
export { default as Role } from './pages/Role/Role';
export { default as RoleUpdateForm } from './pages/Role/RoleUpdateForm';

// Permission Management
export { default as Permission } from './pages/Permission/Permission';
export { default as PermissionUpdateForm } from './pages/Permission/PermissionUpdateForm';

// Profile
export { default as Profile } from './pages/Profile';
