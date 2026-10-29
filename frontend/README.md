# Parthoffset ERP - Frontend

A modern React-based frontend application for the Parthoffset ERP system, designed for managing printing and packaging business operations.

## Tech Stack

- **Framework:** React 18
- **Build Tool:** Vite
- **UI Library:** Chakra UI
- **Routing:** React Router DOM v7
- **State Management:** React Context API
- **HTTP Client:** Axios
- **Charts:** Chart.js with react-chartjs-2
- **Icons:** React Icons
- **Forms:** Custom components with validation

## Features

### Core Modules
- **Dashboard** - Overview and statistics
- **User Management** - Users, Roles, Departments, Designations
- **Client Management** - Clients, Vendors, Suppliers
- **Product Management** - Products, Categories
- **Order Management** - Order Received, Sales Order Booking
- **Production** - Job Sheet Preparation, Job Card Generation
- **Process Approval** - Artwork, Die Drawing, Printing Plate, Emboss, Foils

### Inventory Module
- Inventory Dashboard
- Material Requisition
- Purchase Orders
- Vendor RFQ
- Goods Receipt Note (GRN)
- Material Issue
- Stock Adjustment
- Inventory Tracking
- Inventory Audits
- Job Work Challan (Inward/Outward)
- Reports & Analytics
- Inventory Settings

### UI Features
- Responsive design
- Dark/Light mode support
- Custom toast notifications
- Reusable form components
- Data tables with sorting and pagination
- Modal dialogs
- File upload with drag & drop

## Project Structure

```
frontend/
├── public/           # Static assets
├── src/
│   ├── Admin/        # Admin panel
│   │   ├── components/   # Shared components
│   │   ├── InventoryPages/  # Inventory module pages
│   │   ├── pages/        # Core module pages
│   │   ├── utils/        # Utility functions
│   │   ├── Admin.Routes.jsx
│   │   └── App.jsx
│   ├── Adapters/     # API adapters
│   ├── api/          # API configuration
│   │   ├── services/     # API services
│   │   └── endpoints.js
│   ├── config/       # App configuration
│   ├── context/      # React contexts
│   ├── hooks/        # Custom hooks
│   ├── theme/        # Chakra UI theme
│   └── main.jsx      # Entry point
├── index.html
├── vite.config.js
└── package.json
```

## Getting Started

### Prerequisites
- Node.js (v18 or higher)
- npm or yarn

### Installation

1. Navigate to frontend directory
```bash
cd frontend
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
VITE_API_URL=http://localhost:5000/api
VITE_APP_NAME=Parthoffset ERP
```

### Running the Application

**Development mode:**
```bash
npm run dev
```

**Build for production:**
```bash
npm run build
```

**Preview production build:**
```bash
npm run preview
```

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Start development server |
| `npm run build` | Build for production |
| `npm run preview` | Preview production build |
| `npm run lint` | Run ESLint |

## Key Components

### Custom Hooks
- `useCustomToast` - Centralized toast notifications with consistent styling

### Reusable Components
- `CustomInput` - Styled input field
- `CustomSelect` - Styled select dropdown
- `CustomFormLabel` - Form label component
- `DateInputField` - Date picker component
- `ListingLayout` - Data table with CRUD operations
- `FormLayout` - Form wrapper component
- `SectionLayout` - Form section wrapper

### Context Providers
- `ApiCallContext` - Global API state management
- `AuthContext` - Authentication state

## Styling

The application uses Chakra UI with custom theme configuration. Toast notifications use consistent colors:

| Status | Color |
|--------|-------|
| Success | Teal Green (#1BC5BD) |
| Error | Dark Gray (#3F4254) |
| Warning | Orange (#FFA800) |
| Info | Purple (#8950FC) |

## Browser Support

- Chrome (latest)
- Firefox (latest)
- Safari (latest)
- Edge (latest)

## Author

**Curebits Techlabs**

## License

Private
# test deploy
test
test
