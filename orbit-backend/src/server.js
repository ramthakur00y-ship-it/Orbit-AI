import express from "express";
import cors from "cors";
import dotenv from "dotenv";

import resumeRoutes from "./routes/resumeRoutes.js";
import paymentRoutes from "./routes/paymentRoutes.js";
import authRoutes from "./routes/authRoutes.js";

import connectDB from "./config/db.js";

dotenv.config();
console.log("Gemini Key Loaded:", !!process.env.GEMINI_API_KEY);

const app = express();

// Security Headers
app.use((req, res, next) => {
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
  res.setHeader("Cross-Origin-Embedder-Policy", "unsafe-none");
  next();
});

// Basic Middleware
app.use(cors());
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ limit: "50mb", extended: true }));

// Logging Middleware
app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
  next();
});

// Health Check (does not verify MongoDB)
app.get("/health", (req, res) => {
  res.status(200).json({
    status: "healthy",
    message: "Server is running",
    timestamp: new Date()
  });
});

// Debug Route
app.get("/api/debug-ping", (req, res) => {
  res.json({
    message: "pong",
    timestamp: new Date()
  });
});

// MongoDB Connection Middleware
let isConnected = false;

app.use(async (req, res, next) => {
  try {
    if (!isConnected) {
      await connectDB();
      isConnected = true;
      console.log("✅ MongoDB Connected Successfully");
    }

    next();
  } catch (err) {
    console.error("❌ Failed to connect to MongoDB:", err.message);

    return res.status(500).json({
      message: "Database connection failed"
    });
  }
});

// API Routes
app.use("/api/auth", authRoutes);
app.use("/api/resume", resumeRoutes);
app.use("/api/payment", paymentRoutes);

// Root Route
app.get("/", (req, res) => {
  res.status(200).send("Orbit Backend Running 🚀");
});

// 404 Handler
app.use((req, res) => {
  console.warn(`[404] ${req.method} ${req.path}`);

  res.status(404).json({
    message: "Endpoint not found",
    path: req.path,
    method: req.method
  });
});

// Error Handler
app.use((err, req, res, next) => {
  console.error("Error:", err);

  res.status(500).json({
    message: "Internal server error",
    error: err.message
  });
});

// Server Configuration
const PORT = parseInt(process.env.PORT) || 5000;

// Start Local Server
if (process.env.NODE_ENV !== "production") {
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`✅ Server running locally on port ${PORT}`);
    console.log("🎉 Backend is ready!");
  });
}

// Export for Vercel
export default app;