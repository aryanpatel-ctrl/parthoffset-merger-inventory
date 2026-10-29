/**
 * Swagger/OpenAPI Configuration
 * Provides API documentation at /api-docs
 */

const swaggerJsdoc = require('swagger-jsdoc');

const options = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'ParthOffset API',
      version: '1.0.0',
      description: 'ERP Backend API for Printing Business Management',
      contact: {
        name: 'API Support',
        email: 'support@parthoffset.com',
      },
    },
    servers: [
      {
        url: 'http://localhost:8001',
        description: 'Development server',
      },
      {
        url: 'https://api.parthoffset.com',
        description: 'Production server',
      },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'Enter JWT token obtained from /admin/auth/login',
        },
      },
      schemas: {
        Error: {
          type: 'object',
          properties: {
            status: { type: 'boolean', example: false },
            message: { type: 'string', example: 'Error message' },
            errorCode: { type: 'string', example: 'ERR_1001' },
          },
        },
        Success: {
          type: 'object',
          properties: {
            status: { type: 'boolean', example: true },
            message: { type: 'string', example: 'Operation successful' },
            data: { type: 'object' },
          },
        },
        Pagination: {
          type: 'object',
          properties: {
            total: { type: 'integer', example: 100 },
            page: { type: 'integer', example: 1 },
            limit: { type: 'integer', example: 10 },
            totalPages: { type: 'integer', example: 10 },
          },
        },
        ListResponse: {
          type: 'object',
          properties: {
            status: { type: 'boolean', example: true },
            message: { type: 'string' },
            data: {
              type: 'object',
              properties: {
                data: { type: 'array', items: { type: 'object' } },
                pagination: { $ref: '#/components/schemas/Pagination' },
              },
            },
          },
        },
      },
      parameters: {
        PageParam: {
          name: 'page',
          in: 'query',
          description: 'Page number for pagination',
          schema: { type: 'integer', default: 1, minimum: 1 },
        },
        LimitParam: {
          name: 'limit',
          in: 'query',
          description: 'Number of items per page',
          schema: { type: 'integer', default: 10, minimum: 1, maximum: 100 },
        },
        SearchParam: {
          name: 'search',
          in: 'query',
          description: 'Search keyword',
          schema: { type: 'string' },
        },
        SortParam: {
          name: 'sort',
          in: 'query',
          description: 'Sort field (prefix with - for descending)',
          schema: { type: 'string', example: '-createdAt' },
        },
        StatusParam: {
          name: 'status',
          in: 'query',
          description: 'Filter by status (0=inactive, 1=active, all=include all)',
          schema: { type: 'string', enum: ['0', '1', 'all'] },
        },
      },
    },
    security: [{ bearerAuth: [] }],
    tags: [
      { name: 'Auth', description: 'Authentication endpoints' },
      { name: 'Users', description: 'User management' },
      { name: 'Roles', description: 'Role management' },
      { name: 'Permissions', description: 'Permission management' },
      { name: 'Clients', description: 'Client management' },
      { name: 'Products', description: 'Product management' },
      { name: 'Categories', description: 'Category management' },
      { name: 'Orders', description: 'Order management' },
      { name: 'Sales Order Booking', description: 'Sales order booking' },
      { name: 'Art Work', description: 'Artwork management' },
      { name: 'Production', description: 'Production entities (Foils, Emboss, etc.)' },
      { name: 'Master Data', description: 'Master data (Paper, Machine, Coating, etc.)' },
      { name: 'Reports', description: 'Excel report generation' },
      { name: 'Dashboard', description: 'Dashboard statistics' },
    ],
  },
  apis: [], // We'll use inline documentation
};

// Generate base spec
const swaggerSpec = swaggerJsdoc(options);

// Add paths manually for comprehensive documentation
swaggerSpec.paths = {
  // Auth endpoints
  '/admin/auth/login': {
    post: {
      tags: ['Auth'],
      summary: 'User login',
      security: [],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['userName', 'password'],
              properties: {
                userName: { type: 'string', example: 'admin' },
                password: { type: 'string', example: 'password123' },
              },
            },
          },
        },
      },
      responses: {
        200: {
          description: 'Login successful',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  status: { type: 'boolean', example: true },
                  message: { type: 'string', example: 'Login successful' },
                  accessToken: { type: 'string' },
                  refreshToken: { type: 'string' },
                },
              },
            },
          },
        },
        401: { description: 'Invalid credentials' },
      },
    },
  },
  '/admin/auth/logout': {
    post: {
      tags: ['Auth'],
      summary: 'User logout',
      responses: {
        200: { description: 'Logout successful' },
      },
    },
  },
  '/admin/auth/currentUser': {
    get: {
      tags: ['Auth'],
      summary: 'Get current authenticated user',
      responses: {
        200: { description: 'Current user details' },
        401: { description: 'Not authenticated' },
      },
    },
  },

  // Generic CRUD pattern for all entities
  ...generateCrudPaths('department', 'Departments', 'Master Data'),
  ...generateCrudPaths('designation', 'Designations', 'Master Data'),
  ...generateCrudPaths('category', 'Categories', 'Categories'),
  ...generateCrudPaths('paper-type', 'Paper Types', 'Master Data'),
  ...generateCrudPaths('paper', 'Papers', 'Master Data'),
  ...generateCrudPaths('machine', 'Machines', 'Master Data'),
  ...generateCrudPaths('order-mode', 'Order Modes', 'Master Data'),
  ...generateCrudPaths('coating', 'Coatings', 'Master Data'),
  ...generateCrudPaths('lamination', 'Laminations', 'Master Data'),
  ...generateCrudPaths('binding', 'Bindings', 'Master Data'),
  ...generateCrudPaths('pesting', 'Pestings', 'Master Data'),
  ...generateCrudPaths('ink-and-chemical', 'Ink & Chemicals', 'Master Data'),
  ...generateCrudPaths('offset-die', 'Offset Dies', 'Master Data'),
  ...generateCrudPaths('gst', 'GST', 'Master Data'),
  ...generateCrudPaths('client', 'Clients', 'Clients'),
  ...generateCrudPaths('vendor', 'Vendors', 'Clients'),
  ...generateCrudPaths('supplier', 'Suppliers', 'Clients'),
  ...generateCrudPaths('product', 'Products', 'Products'),
  ...generateCrudPaths('user', 'Users', 'Users'),
  ...generateCrudPaths('role', 'Roles', 'Roles'),
  ...generateCrudPaths('permission', 'Permissions', 'Permissions'),
  ...generateCrudPaths('order-received', 'Orders Received', 'Orders'),
  ...generateCrudPaths('sales-order-booking', 'Sales Order Bookings', 'Sales Order Booking'),
  ...generateCrudPaths('art-work', 'Art Works', 'Art Work'),
  ...generateCrudPaths('foils', 'Foils', 'Production'),
  ...generateCrudPaths('foils-block', 'Foils Blocks', 'Production'),
  ...generateCrudPaths('emboss', 'Emboss', 'Production'),
  ...generateCrudPaths('emboss-block', 'Emboss Blocks', 'Production'),
  ...generateCrudPaths('die-drawing', 'Die Drawings', 'Production'),
  ...generateCrudPaths('printing-plate', 'Printing Plates', 'Production'),
  ...generateCrudPaths('coating-plate', 'Coating Plates', 'Production'),
  ...generateCrudPaths('job-sheet-preparation', 'Job Sheet Preparations', 'Production'),
  ...generateCrudPaths('job-card-generate', 'Job Card Generations', 'Production'),
  ...generateCrudPaths('audit-logs', 'Audit Logs', 'Dashboard'),

  // Dashboard
  '/admin/dashboard/process-approval-stats': {
    get: {
      tags: ['Dashboard'],
      summary: 'Get process approval statistics',
      responses: {
        200: { description: 'Process approval stats' },
      },
    },
  },

  // Reports
  '/admin/reports/order-received': {
    get: {
      tags: ['Reports'],
      summary: 'Download Order Received report (Excel)',
      parameters: [
        { name: 'startDate', in: 'query', schema: { type: 'string', format: 'date' } },
        { name: 'endDate', in: 'query', schema: { type: 'string', format: 'date' } },
      ],
      responses: {
        200: { description: 'Excel file download' },
      },
    },
  },
  '/admin/reports/sales-order-booking': {
    get: {
      tags: ['Reports'],
      summary: 'Download Sales Order Booking report (Excel)',
      responses: { 200: { description: 'Excel file download' } },
    },
  },
  '/admin/reports/art-work': {
    get: {
      tags: ['Reports'],
      summary: 'Download Art Work report (Excel)',
      responses: { 200: { description: 'Excel file download' } },
    },
  },
};

/**
 * Helper function to generate CRUD paths for an entity
 */
function generateCrudPaths(path, name, tag) {
  return {
    [`/admin/${path}`]: {
      get: {
        tags: [tag],
        summary: `Get all ${name}`,
        parameters: [
          { $ref: '#/components/parameters/PageParam' },
          { $ref: '#/components/parameters/LimitParam' },
          { $ref: '#/components/parameters/SearchParam' },
          { $ref: '#/components/parameters/SortParam' },
          { $ref: '#/components/parameters/StatusParam' },
        ],
        responses: {
          200: {
            description: `List of ${name}`,
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ListResponse' } },
            },
          },
        },
      },
      post: {
        tags: [tag],
        summary: `Create new ${name.slice(0, -1)}`,
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object' } } },
        },
        responses: {
          201: { description: `${name.slice(0, -1)} created successfully` },
          400: { description: 'Validation error' },
        },
      },
    },
    [`/admin/${path}/{id}`]: {
      get: {
        tags: [tag],
        summary: `Get ${name.slice(0, -1)} by ID`,
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: {
          200: { description: `${name.slice(0, -1)} details` },
          404: { description: 'Not found' },
        },
      },
      put: {
        tags: [tag],
        summary: `Update ${name.slice(0, -1)}`,
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object' } } },
        },
        responses: {
          200: { description: `${name.slice(0, -1)} updated successfully` },
          404: { description: 'Not found' },
        },
      },
      delete: {
        tags: [tag],
        summary: `Delete ${name.slice(0, -1)} (soft delete)`,
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
        ],
        responses: {
          200: { description: `${name.slice(0, -1)} deleted successfully` },
          404: { description: 'Not found' },
        },
      },
    },
  };
}

module.exports = swaggerSpec;
