// import express from "express";

// const app = express();

// const port = 8000;

// app.get("/", (req, res) => {
//   res.send("Hello World from PH..");
// });

// app.listen(port, () => {
//   console.log(`Example app listening on port ${port}`);
// });


// import "dotenv/config";
// import { MongoClient } from "mongodb";

// const client = new MongoClient(process.env.MONGODB_URI);

// export async function connectToMongoDB() {
//   try {
//     await client.connect();
//     console.log("You successfully connected to MongoDB!");
//     return client;
//   } catch (err) {
//     console.dir(err);
//   }
// }

// connectToMongoDB();


// const verifyToken = async (req, res, next) => {
//   const authHeader = req.headers.authorization;

//   if (!authHeader) {
//     return res.status(401).send({ msg: "Unauthorized!" });
//   }

//   const token = authHeader.split(" ")[1];

//   if (!token) {
//     return res.status(401).send({ msg: "Unauthorized!" });
//   }

//   const JWKS = createRemoteJWKSet(
//     new URL(`${process.env.CLIENT_URL}/api/auth/jwks`),
//   );

//   try {
//     const { payload } = await jwtVerify(token, JWKS);

//     next();
//   } catch (error) {
//     return res.status(500).send({ msg: "Server Error!" });
//   }
// };
// import { createRemoteJWKSet, jwtVerify } from "jose";


// import { headers } from "next/headers";
// import { auth } from "./auth";

// export const getTokenFromServer = async () => {
//   const jwtToken = await auth.api.getToken({
//     headers: await headers(),
//   });

//   const token = jwtToken?.token;

//   return token;
// };




import "dotenv/config";
import express from "express";
import cors from "cors";
import multer from "multer";
import { MongoClient } from "mongodb";
import { createRemoteJWKSet, jwtVerify } from "jose";

const app = express();

const PORT = process.env.PORT || 8000;

// ======================================
// 1. ENVIRONMENT VARIABLES
// ======================================

const MONGODB_URI = process.env.MONGODB_URI;
const CLIENT_URL = process.env.CLIENT_URL;
const IMGBB_API_KEY = process.env.IMGBB_API_KEY;

if (!MONGODB_URI) {
  throw new Error("MONGODB_URI is missing in .env");
}

if (!CLIENT_URL) {
  throw new Error("CLIENT_URL is missing in .env");
}

// ======================================
// 2. MONGODB CONNECTION
// ======================================

const client = new MongoClient(MONGODB_URI);

let clientPromise;

const connectToMongoDB = async () => {
  try {
    if (!clientPromise) {
      clientPromise = client.connect();
    }

    await clientPromise;

    console.log("MongoDB connected successfully!");

    return client;
  } catch (error) {
    clientPromise = null;
    console.error("MongoDB connection failed:", error);
    throw error;
  }
};

// ======================================
// 3. CORS CONFIGURATION
// ======================================

const allowedOrigins = (
  process.env.CLIENT_URLS ||
  CLIENT_URL
)
  .split(",")
  .map((url) => url.trim().replace(/\/$/, ""));

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }

      return callback(new Error("Not allowed by CORS"));
    },
    credentials: true,
    methods: ["GET", "POST", "PATCH", "DELETE"],
    allowedHeaders: ["Content-Type", "Authorization"],
  })
);

app.use(express.json());

// ======================================
// 4. BETTER AUTH JWT VERIFICATION
// ======================================

const JWKS = createRemoteJWKSet(
  new URL("/api/auth/jwks", CLIENT_URL)
);

const verifyToken = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader) {
      return res.status(401).json({
        message: "Unauthorized! Token is required.",
      });
    }

    const [scheme, token, ...extra] = authHeader.split(" ");

    if (scheme !== "Bearer" || !token || extra.length > 0) {
      return res.status(401).json({
        message: "Invalid authorization format.",
      });
    }

    const { payload } = await jwtVerify(token, JWKS);

    req.user = payload;

    next();
  } catch (error) {
    console.error("JWT verification failed:", error.message);

    return res.status(401).json({
      message: "Invalid or expired token.",
    });
  }
};

// ======================================
// 5. MULTER CONFIGURATION
// ======================================

const storage = multer.memoryStorage();

const upload = multer({
  storage,
  limits: {
    fileSize: 5 * 1024 * 1024,
  },
  fileFilter: (req, file, callback) => {
    const allowedTypes = [
      "image/jpeg",
      "image/png",
      "image/webp",
    ];

    if (!allowedTypes.includes(file.mimetype)) {
      const error = new Error(
        "Only JPG, PNG and WEBP images are allowed."
      );

      error.status = 400;

      return callback(error);
    }

    callback(null, true);
  },
});

// ======================================
// 6. HOME ROUTE
// ======================================

app.get("/", (req, res) => {
  res.status(200).send("Hello World from PizzaHub!");
});

// ======================================
// 7. IMGBB PROFILE IMAGE UPLOAD
// ======================================

app.post(
  "/api/upload/profile-image",
  upload.single("image"),
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({
          message: "Please select an image.",
        });
      }

      if (!IMGBB_API_KEY) {
        return res.status(500).json({
          message: "ImgBB API key is missing.",
        });
      }

      const formData = new FormData();

      const base64Image = req.file.buffer.toString("base64");

      formData.append("image", base64Image);

      const imageName = req.file.originalname
        .replace(/\.[^/.]+$/, "")
        .replace(/[^a-zA-Z0-9_-]/g, "-")
        .slice(0, 100);

      formData.append("name", imageName);

      const response = await fetch(
        `https://api.imgbb.com/1/upload?key=${encodeURIComponent(IMGBB_API_KEY)}`,
        {
          method: "POST",
          body: formData,
        }
      );

      const result = await response.json();

      if (
        !response.ok ||
        !result.success ||
        !result.data?.url
      ) {
        console.error("ImgBB upload failed:", result);

        return res.status(502).json({
          message: "Image upload failed.",
        });
      }

      return res.status(200).json({
        message: "Image uploaded successfully!",
        imageUrl: result.data.url,
      });
    } catch (error) {
      console.error("ImgBB upload error:", error);

      return res.status(500).json({
        message: "Unable to upload image.",
      });
    }
  }
);

// ======================================
// 8. PROTECTED ROUTE EXAMPLE
// ======================================

app.get("/api/protected", verifyToken, (req, res) => {
  return res.status(200).json({
    message: "Authentication successful!",
    user: req.user,
  });
});

// ======================================
// 9. ERROR HANDLING
// ======================================

app.use((error, req, res, next) => {
  console.error("Server Error:", error);

  if (error instanceof multer.MulterError) {
    if (error.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({
        message: "Image must be smaller than 5 MB.",
      });
    }

    return res.status(400).json({
      message: error.message,
    });
  }

  if (error.status === 400) {
    return res.status(400).json({
      message: error.message,
    });
  }

  if (error.message === "Not allowed by CORS") {
    return res.status(403).json({
      message: "Origin not allowed.",
    });
  }

  return res.status(500).json({
    message: "Internal server error.",
  });
});

// ======================================
// 10. START SERVER
// ======================================

const startServer = async () => {
  try {
    await connectToMongoDB();

    app.listen(PORT, () => {
      console.log(`PizzaHub server running on port ${PORT}`);
    });
  } catch (error) {
    console.error("Server startup failed:", error);
    process.exit(1);
  }
};

startServer();
