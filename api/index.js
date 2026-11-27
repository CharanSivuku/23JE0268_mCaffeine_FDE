// Vercel serverless entry point. Every /api/* request is rewritten here (see vercel.json).
// The Express app is created once per warm instance and reused across invocations.
import app from '../server/app.js';

export default app;
