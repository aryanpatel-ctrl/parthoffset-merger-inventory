# Parthoffset ERP - Backend API

A comprehensive ERP (Enterprise Resource Planning) backend API built with Node.js, Express, and MongoDB for managing printing and packaging business operations.

## Tech Stack

- **Runtime:** Node.js
- **Framework:** Express 5.x
- **Database:** MongoDB with Mongoose ODM
- **Authentication:** JWT (JSON Web Tokens)
- **Validation:** Joi
- **Documentation:** Swagger (OpenAPI)
- **Testing:** Jest with Supertest
- **Logging:** Winston with daily rotate file

## Features

### Core Modules
- **User Management** - Users, Roles, Permissions, Departments, Designations
- **Client Management** - Clients, Vendors, Suppliers
- **Product Management** - Products, Categories, Paper Types
- **Order Management** - Order Received, Sales Order Booking
- **Production** - Job Sheet Preparation, Job Card Generation
- **Process Approval** - Artwork, Die Drawing, Printing Plate, Coating Plate, Emboss, Foils

### Inventory Module
- Material Requisition
- Purchase Orders
- Vendor RFQ (Request for Quotation)
- Goods Receipt Note (GRN)
- Material Issue
- Stock Adjustment
- Inventory Tracking
- Inventory Audits
- Job Work Challan (Inward/Outward)
- Inventory Reports & Dashboard

### Additional Features
- Audit Logging with data hydration
- Role-based access control (RBAC)
- Rate limiting
- Request sanitization
- CORS support
- File uploads with Multer
- PDF generation
- Excel export

## Project Structure

```
backend/
├── config/           # Configuration files
├── controllers/      # Route controllers
├── middlewares/      # Express middlewares
├── models/           # Mongoose models
├── routes/           # API routes
│   ├── admin/        # Admin routes
│   │   └── inventory/  # Inventory module routes
│   └── auth.routes.js
├── services/         # Business logic services
├── utils/            # Utility functions
├── validators/       # Joi validation schemas
├── logs/             # Application logs
├── uploads/          # File uploads
└── server.js         # Entry point
```

## Getting Started

### Prerequisites
- Node.js (v18 or higher)
- MongoDB (v6 or higher)
- npm or yarn

### Installation

1. Clone the repository
```bash
git clone https://github.com/Curebits-Techlabs/parthoffset_api.git
cd parthoffset_api
```

2. Install dependencies
```bash
npm install
```

3. Create environment file
```bash
cp .env.example .env
```

4. Configure environment variables
```env
PORT=5000
MONGODB_URI=mongodb://localhost:27017/parthoffset
JWT_SECRET=your-secret-key
JWT_EXPIRE=7d
NODE_ENV=development
```

5. Seed initial data (optional)
```bash
npm run seed:master
npm run seed:permissions
```

### Running the Server

**Development mode:**
```bash
npm run dev
```

**Production mode:**
```bash
npm start
```

## API Documentation

Swagger documentation is available at:
```
http://localhost:5000/api-docs
```

## Scripts

| Command | Description |
|---------|-------------|
| `npm start` | Start production server |
| `npm run dev` | Start development server with nodemon |
| `npm test` | Run tests |
| `npm run test:watch` | Run tests in watch mode |
| `npm run test:coverage` | Run tests with coverage report |
| `npm run seed:master` | Seed master data |
| `npm run seed:permissions` | Seed permissions |

## API Endpoints

### Authentication
- `POST /api/auth/login` - User login
- `POST /api/auth/refresh` - Refresh token
- `POST /api/auth/logout` - User logout

### Admin Routes (Protected)
All admin routes are prefixed with `/api/admin`

- `/users` - User management
- `/roles` - Role management
- `/permissions` - Permission management
- `/clients` - Client management
- `/vendors` - Vendor management
- `/products` - Product management
- `/orders` - Order management
- `/inventory/*` - Inventory module

## Author

**Curebits Techlabs**

## License

ISC
