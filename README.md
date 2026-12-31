# Bechedaw.com — Server API

Bechedaw.com is a full-stack community buy-and-sell marketplace for pre-owned goods. This repository contains the backend application built with Node.js, Express.js, and MongoDB.

The backend follows a modular architecture and provides APIs for authentication, users, seller applications, listings, orders, payments, reviews, marketplace management, and other supported features.

## Live Links

- **Backend API:** https://bechedaw-three.vercel.app/
- **Frontend Website:** https://bechedaw-client-psi-nine.vercel.app/
- **Server Repository:** https://github.com/kmnayeem/Bechedaw-PH-B14-A10-Server
- **Client Repository:** https://github.com/kmnayeem/Bechedaw-PH-B14-A10-Client

## Project Purpose

The purpose of this backend is to provide secure and reliable APIs for a community marketplace where buyers can purchase pre-owned products and approved sellers can publish listings.

It manages marketplace data, authentication, role-based authorization, seller approval, listing moderation, payment verification, and dashboard statistics where implemented.

## Key Features

- Modular Express.js backend architecture.
- REST APIs for marketplace operations.
- MongoDB database integration.
- Better Auth integration and JWT-based authorization.
- Role-based access control for Admin, User, and Seller.
- Seller application and approval workflow.
- Product listing creation and admin moderation.
- Product categories and listing management.
- Order and payment record management.
- Stripe checkout integration, where configured.
- Review and wishlist functionality, where implemented.
- Image upload integration, where configured.
- Gemini-powered AI shopping assistant, where configured.
- Search, filtering, sorting, and pagination APIs.
- Dashboard statistics and analytics, where implemented.
- Input validation and centralized error handling.
- CORS configuration for the deployed frontend.

## Technology Stack

- Node.js
- Express.js
- MongoDB
- Better Auth
- JWT authentication
- JOSE
- dotenv
- CORS
- Multer
- Stripe
- Google GenAI SDK
- Nodemon

The exact dependencies and versions are defined in `package.json` and `package-lock.json`.

## Backend Architecture

The backend follows a modular pattern to keep application code organized and maintainable.

Typical responsibilities include:

- `src/app.js` — configures Express middleware and API routes.
- `src/server.js` — starts the local development server.
- Serverless entry point — exports the Express application for Vercel deployment.
- Routes — define API endpoints.
- Controllers — handle incoming requests and responses.
- Services — contain business logic.
- Middleware — handles authentication, authorization, and request validation.
- Database configuration — manages MongoDB connections.

The exact file paths should match the current repository structure.

## Database Collections

The assignment's logical data model includes:

1. **users** — user profiles, roles, seller status, and account status.
2. **categories** — product categories and category information.
3. **listings** — product details, prices, images, conditions, and approval status.
4. **orders** — buyer, seller, listing, and order information.
5. **payments** — payment transactions and payment statuses.
6. **reviews** — buyer reviews and seller ratings.
7. **sellerApplications** — seller applications and admin review decisions.

The assignment document mentions eight collections but explicitly describes seven. Any additional collection should be documented after confirming that it exists in the implementation.

## Environment Variables

Create a `.env` file in the server project root.

Example configuration:

```env
PORT=8000
NODE_ENV=development

MONGODB_URI=mongodb+srv://<username>:<password>@<cluster>/<database>
MONGODB_DB_NAME=bechedaw

CLIENT_URL=https://bechedaw-client-psi-nine.vercel.app
FRONTEND_URL=https://bechedaw-client-psi-nine.vercel.app

IMGBB_API_KEY=
STRIPE_SECRET_KEY=
STRIPE_CURRENCY=bdt

GEMINI_API_KEY=
GEMINI_MODEL=gemini-3.5-flash-lite
```

Add Better Auth, Google OAuth, Stripe, or other variables only as required by the actual server implementation.

**Important security notes:**
- Use the exact environment variable names referenced in the source code.
- Keep MongoDB credentials and private API keys in server-side environment variables.
- Never expose private keys using `NEXT_PUBLIC_*`.
- Configure the MongoDB database name and connection string correctly.
- Configure CORS and authentication trusted origins for the deployed frontend.
- If Stripe webhook handling is not implemented, do not configure an unused webhook secret.
- Redeploy the server after changing production environment variables.

Never commit `.env` files or production credentials.

## Installation and Setup

### 1. Clone the repository

```bash
git clone https://github.com/kmnayeem/Bechedaw-PH-B14-A10-Server.git
```

### 2. Navigate to the project directory

```bash
cd Bechedaw-PH-B14-A10-Server
```

### 3. Install dependencies

```bash
npm install
```

### 4. Configure environment variables

Create a `.env` file and add the required configuration.

### 5. Start the development server

```bash
npm run dev
```

Use the actual scripts defined in `package.json`. If the project uses `npm start` for local execution, run:

```bash
npm start
```

## Authentication and Authorization

The backend is responsible for enforcing authentication and permissions.

- Verify authentication tokens using the configured Better Auth-compatible JWT verification method.
- Protect private API endpoints with authentication middleware.
- Restrict admin endpoints to authorized administrators.
- Prevent pending or rejected sellers from creating listings.
- Verify that users can access only their own private resources.
- Prevent sellers from modifying other sellers' listings or orders.
- Validate user roles on the backend rather than trusting frontend route checks.

## Listing Approval Workflow

1. A seller submits a product listing.
2. The listing is stored with a pending approval status.
3. An administrator reviews the listing.
4. Approved listings become available in the public marketplace.
5. Rejected listings must not appear as approved public listings.

The backend must enforce this workflow even if a user attempts to call the API directly.

## Payment Integration

The backend manages the payment workflow and must remain the source of truth for transactions.

- Retrieve the product price from the database.
- Create checkout sessions using server-side payment credentials.
- Verify successful payments using the payment provider's supported verification flow.
- Store transaction details in the payments collection.
- Update order and payment statuses only after successful verification.
- Prevent duplicate successful payments for the same order.
- Reject payments for invalid, cancelled, or otherwise ineligible orders.
- Never trust the amount submitted by the frontend.

## AI Shopping Assistant

Bechedaw Assistant uses a backend AI integration to help users find relevant marketplace products and understand platform features.

- Keep the Gemini API key on the server.
- Retrieve relevant listings from actual marketplace data.
- Provide only safe, approved listing information to the assistant.
- Do not invent products, prices, or availability.
- Return meaningful errors if the AI service is unavailable.

## Deployment on Vercel

1. Import the server repository into Vercel.
2. Configure the correct project root and serverless entry point.
3. Add the required environment variables in Vercel project settings.
4. Confirm that the serverless entry point and routing configuration match the actual repository structure.
5. Deploy the project.
6. Check deployment logs for database, module, and configuration errors.
7. Verify the API endpoints using the deployed backend URL.
8. Configure CORS and authentication origins for the deployed frontend.
9. Test authentication, database operations, and payment verification in production.

A successful deployment or health endpoint does not guarantee that every API operation works correctly.

## Security Requirements

- Keep all private credentials in environment variables.
- Validate request bodies, query parameters, IDs, and uploaded files.
- Verify JWTs and enforce role-based access control.
- Check resource ownership before returning or modifying private data.
- Prevent unauthorized listing, order, and payment modifications.
- Calculate purchase amounts on the server.
- Verify payment results before updating payment records.
- Prevent duplicate payments and duplicate reviews.
- Use appropriate HTTP status codes and safe error messages.
- Reuse MongoDB connections safely in serverless environments.

## API Testing Checklist

- [ ] The deployed API responds successfully.
- [ ] MongoDB connects correctly in production.
- [ ] Registration and login work with the configured authentication system.
- [ ] Valid JWTs are accepted and invalid tokens are rejected.
- [ ] CORS allows the intended frontend origin.
- [ ] Seller approval is enforced.
- [ ] Listing approval is enforced.
- [ ] Admin-only endpoints reject unauthorized users.
- [ ] Users cannot access other users' private orders.
- [ ] Payment amounts are retrieved from the database.
- [ ] Duplicate payment processing is prevented.
- [ ] Review eligibility and duplicate reviews are enforced.
- [ ] Image uploads validate file types and sizes.
- [ ] AI recommendations use real marketplace data.
- [ ] Dashboard analytics are calculated on the backend where implemented.
- [ ] MongoDB connections are reused safely during serverless execution.

## Test Credentials

Replace the following placeholders with verified demo credentials before submitting the assignment.

| Role | Email | Password |
|---|---|---|
| Admin | ADD_ADMIN_EMAIL | ADD_ADMIN_PASSWORD |
| Approved Seller | ADD_APPROVED_SELLER_EMAIL | ADD_APPROVED_SELLER_PASSWORD |
| Buyer | ADD_BUYER_EMAIL | ADD_BUYER_PASSWORD |

Use dedicated test accounts and never publish production credentials.

## Related Repository

**Frontend Repository:** https://github.com/kmnayeem/Bechedaw-PH-B14-A10-Client

## Author

Developed as part of Assignment 10 — Bechedaw.com Community Buy & Sell Marketplace.
